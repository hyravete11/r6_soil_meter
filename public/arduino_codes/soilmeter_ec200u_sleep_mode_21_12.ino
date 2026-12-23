/*
 * SoilMeter M1 - Soil Moisture + Battery + LTE Cloud Upload
 * Board: Raspberry Pi Pico W (RP2040) + Quectel EC200U (LTE Cat 1)
 *
 * Updated for the new web application (https://soil-meter.netlify.app):
 *   POST /api/telemetry          -> push a reading (serialNo, moisture, battery, message)
 *   GET  /api/telemetry/request  -> poll for the "Read now" requests queued on the dashboard
 *
 * Power-saving operation:
 *   1. EC200U obtains network time using AT+QLTS=1.
 *   2. Pico W keeps time using millis() while the EC200U supply is cut (GP10 LOW).
 *   3. At each UTC schedule boundary, Pico W powers the EC200U back on, reads
 *      sensors, uploads telemetry, synchronizes time again, then cuts the supply.
 *
 * Sensor logic (12-bit ADC table + battery divider) comes from Soil_Sensor.ino:
 *   Battery minimum : 6.50 V      Battery maximum : 8.25 V     Charging : > 8.33 V
 *
 * Wiring (EC200U UART is 1.8 V -> use a level shifter):
 *   EC200U TXD -> GP1 (Serial1 RX)     EC200U RXD -> GP0 (Serial1 TX)
 *   Modem power is switched by GP10: HIGH = supply on, LOW = supply off.
 *   While the EC200U supply is cut, GP0/GP1 are driven LOW (higher impedance).
 *   GND <-> GND                        VCC -> 3.8-4.2 V, >= 2 A (NOT the Pico 5V pin)
 *   Soil sensor AO -> GP26 (ADC0)      Battery divider -> GP27 (ADC1)
 */

#include <Arduino.h>
#include <time.h>


// Must already exist in the devices table (dashboard "Add device").
const char SERIAL_NO[] = "R6L-SMS1-0001";


// Declare this type before the functions that use it.
// Arduino generates function prototypes before the sketch body.
struct NetworkTime {
  int year;
  int month;
  int day;
  int hour;
  int minute;
  int second;
};

// =====================================================
// PIN CONFIGURATION
// =====================================================

#define FREQ_OUT_PIN   13      // PWM excitation for the soil sensor
#define ADC_IN_PIN     26      // Soil sensor analogue output (ADC0)
#define BATT_VOLT_PIN  27      // Battery divider (ADC1)
#define CHARGE_STATUS_PIN 11     // LOW = charging, HIGH = normal operation
#define EC200U_POWER_PIN 10      // HIGH = EC200U supply on, LOW = EC200U supply off

#define MODEM_SERIAL   Serial1 // EC200U UART (TX = GP0, RX = GP1)
#define MODEM_TX_PIN   0       // Pico GP0 -> EC200U RXD
#define MODEM_RX_PIN   1       // Pico GP1 <- EC200U TXD

// =====================================================
// IDENTITY / CLOUD CONFIGURATION
// =====================================================


// Must match the server's TELEMETRY_API_KEY. Keep it empty ("") when the
// deployment does not enforce an API key.
const char API_KEY[] = "";

const char TELEMETRY_URL[] = "https://robo6-soilmeter.vercel.app/api/telemetry";

// =====================================================
// SENSOR CONFIGURATION
// =====================================================

const float V_REF   = 3.3f;
const float ADC_MAX = 4095.0f;   // 12-bit ADC

const float MIN_BATTERY_VOLTAGE = 5.80f;
const float MAX_BATTERY_VOLTAGE = 8.20f;
//const float Charging_BATTERY_VOLTAGE = 8.30f;



// --- Excitation & Sampling Settings ---
const uint32_t EXCITATION_FREQ_HZ = 40000; // 40 kHz
const uint16_t SETTLING_TIME_MS   = 15;    // Settling time for C2 (100 nF)
const uint8_t  NUM_SAMPLES        = 32;    // Samples averaged per reading

// --- 5-Point Calibration Lookup Table (Sorted Strictly High ADC -> Low ADC) ---
// Matched to your latest 6mm x 120mm probe side-by-side STD sensor test data:
//   3894 ->   0.0% (Open Air)
//   3874 ->   8.0% (Dry Soil)
//   2757 ->  19.6% (~20% Wet Soil)
//   2132 ->  56.7% (~56% Wet Soil)
//   2100 -> 100.0% (Full Water)
const int   ADC_TABLE[] = { 3894, 3218, 2928, 2533, 2199 };  // 3894, 3874, 2757, 2132, 2100
const float STD_PCT[]   = {  0.0,  8.0, 20, 50, 100.0 };
const uint8_t TABLE_SIZE = sizeof(ADC_TABLE) / sizeof(ADC_TABLE[0]);

// // --- Smoothing Filter for Field Stability ---
// float smoothedMoisture = -1.0f;
// const float EMA_ALPHA  = 0.9f; // 0.35 = fast response + zero field jitter

// --- Adaptive Smoothing Filter (Fast Response + Zero Jitter) ---
float smoothedMoisture = -1.0f;
const float ALPHA_FAST = 0.9f; // Fast tracking when probes move or soil is watered
const float ALPHA_SLOW = 0.35f; // Smooth filtering for tiny steady-state noise

// =====================================================
// SCHEDULE CONFIGURATION
#define UPLOAD_INTERVAL_MINUTES 60
static_assert(UPLOAD_INTERVAL_MINUTES == 1 ||
              UPLOAD_INTERVAL_MINUTES == 2 ||
              UPLOAD_INTERVAL_MINUTES == 5 ||
              UPLOAD_INTERVAL_MINUTES == 30 ||
              UPLOAD_INTERVAL_MINUTES == 60, 
              "Unsupported upload interval");

const uint32_t MODEM_WAKE_SETTLE_MS = 3000UL;   // EC200U supply ramp + boot wait
const uint32_t MODEM_SLEEP_SETTLE_MS = 1000UL;  // EC200U power-down settle
const uint32_t NETWORK_TIME_RETRY_MS = 30000UL;

// Charging markers uploaded to the dashboard so it can time each charging
// session. These strings must match the constants in
// components/dashboard/dashboard-utils.ts.
const char CHARGING_START_MESSAGE[] = "Charging mode";
const char CHARGING_END_MESSAGE[] = "charging mode ended";

// =====================================================
// GLOBAL VARIABLES
float latestMoisture = 0.0f;
float latestBattery = 0.0f;
float latestBatteryVolt = 0.0f;
bool hasValidReading = false;
bool modemReady = false;
bool modemSleeping = false;         // true while the EC200U supply is cut
bool chargingReported = false;      // true once the "Charging mode" marker went up
uint32_t scheduledWakeMillis = 0;
bool scheduleArmed = false;

// Pico W UTC clock, anchored to the latest EC200U AT+QLTS=1 reading.
int64_t utcBaseEpoch = 0;
uint32_t utcBaseMillis = 0;
uint32_t lastUtcPrintMillis = 0;
const uint32_t UTC_PRINT_INTERVAL_MS = 5000UL;
bool utcClockValid = false;

int64_t daysFromCivil(int year, unsigned month, unsigned day) {
  year -= (month <= 2);
  const int era = (year >= 0 ? year : year - 399) / 400;
  const unsigned yoe = (unsigned)(year - era * 400);
  const unsigned mp = month > 2 ? month - 3 : month + 9;
  const unsigned doy = (153 * mp + 2) / 5 + day - 1;
  const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return (int64_t)era * 146097 + (int64_t)doe - 719468;
}
int64_t toUnixUtc(const NetworkTime &t) {
  return daysFromCivil(t.year, t.month, t.day) * 86400LL +
         t.hour * 3600LL + t.minute * 60LL + t.second;
}

// =====================================================
// MODEM RESPONSE: WAIT FOR A TOKEN
// =====================================================

String waitForToken(
  const char *target,
  uint32_t timeout
) {

  String response = "";
  unsigned long start = millis();

  while (millis() - start < timeout) {

    while (MODEM_SERIAL.available()) {

      char c = MODEM_SERIAL.read();

      Serial.write(c);
      response += c;

      if (response.indexOf(target) >= 0) {
        return response;
      }

      if (response.indexOf("\r\nERROR\r\n") >= 0 ||
          response.indexOf("+CME ERROR:") >= 0 ||
          response.indexOf("+CMS ERROR:") >= 0) {
        return response;
      }

      if (response.length() > 2000) {
        response.remove(0, 1000);
      }
    }
  }

  Serial.print("\nTimeout waiting for: ");
  Serial.println(target);

  return response;
}

// =====================================================
// WAIT FOR A COMPLETE MODEM RESULT LINE
// =====================================================

String waitForResultLine(
  const char *prefix,
  uint32_t timeout
) {

  String currentLine = "";
  unsigned long start = millis();

  while (millis() - start < timeout) {

    while (MODEM_SERIAL.available()) {

      char c = MODEM_SERIAL.read();

      Serial.write(c);

      if (c == '\r') {
        continue;
      }

      if (c == '\n') {

        if (currentLine.indexOf(prefix) >= 0) {

          Serial.println("\nComplete modem result line:");
          Serial.println(currentLine);

          return currentLine;
        }

        currentLine = "";
      }
      else {

        currentLine += c;

        if (currentLine.length() > 500) {
          currentLine.remove(0, 250);
        }
      }
    }
  }

  Serial.print("\nTimeout waiting for complete result: ");
  Serial.println(prefix);

  return "";
}

// =====================================================
// READ AN HTTP RESPONSE BODY (after AT+QHTTPREAD CONNECT)
// Captures everything until the modem prints "+QHTTPREAD: 0".
// =====================================================

String readHttpBody(uint32_t timeout) {

  String response = "";
  unsigned long start = millis();

  while (millis() - start < timeout) {

    while (MODEM_SERIAL.available()) {

      char c = MODEM_SERIAL.read();

      Serial.write(c);
      response += c;

      if (response.indexOf("+QHTTPREAD:") >= 0) {
        return response;
      }

      if (response.length() > 4000) {
        response.remove(0, 2000);
      }
    }
  }

  return response;
}

// =====================================================
// SEND AT COMMAND
// =====================================================

bool sendCommand(
  const String &cmd,
  const char *expected,
  uint32_t timeout = 5000
) {

  Serial.print("\n>> ");
  Serial.println(cmd);

  MODEM_SERIAL.println(cmd);

  String response = waitForToken(expected, timeout);

  if (response.indexOf("ERROR") >= 0) {
    Serial.println("\nModem returned ERROR.");
    return false;
  }

  return response.indexOf(expected) >= 0;
}

// =====================================================
// JSON ESCAPE
// =====================================================

String escapeJSON(const String &input) {

  String output = "";

  for (unsigned int i = 0; i < input.length(); i++) {

    char c = input[i];

    if (c == '"' || c == '\\') {
      output += '\\';
      output += c;
    }
    else if (c == '\n') {
      output += "\\n";
    }
    else if (c == '\r') {
      output += "\\r";
    }
    else if (c == '\t') {
      output += "\\t";
    }
    else if ((uint8_t)c >= 32) {
      output += c;
    }
  }

  return output;
}

// =====================================================
// CHARGING STATUS
// =====================================================
bool isCharging() {
  return digitalRead(CHARGE_STATUS_PIN) == LOW;
}

// =====================================================
// SENSOR INITIALIZATION
// =====================================================

void initializeSensor() {

  pinMode(FREQ_OUT_PIN, OUTPUT);
  analogWrite(FREQ_OUT_PIN, 0);  // PWM excitation OFF at startup
  digitalWrite(FREQ_OUT_PIN, LOW);

  analogReadResolution(12);
  analogWriteFreq(EXCITATION_FREQ_HZ);
  analogWriteRange(255);

  Serial.println("Soil Moisture Sensor Initialized (6mm x 120mm STD-Calibrated)");
}

// =====================================================
// READ SOIL RAW ADC (trimmed mean)
// =====================================================

int readFilteredSoilADC() {

  // Enable 40 kHz excitation only for the soil sensor measurement.
  analogWrite(FREQ_OUT_PIN, 128);
  delay(SETTLING_TIME_MS);

  int samples[NUM_SAMPLES];
  for (uint8_t i = 0; i < NUM_SAMPLES; i++) {
    samples[i] = analogRead(ADC_IN_PIN);
    delayMicroseconds(100);
  }

  // Immediately disable PWM after the final soil ADC sample.
  analogWrite(FREQ_OUT_PIN, 0);
  digitalWrite(FREQ_OUT_PIN, LOW);

  // Sort and take trimmed mean (discards lowest 4 and highest 4 samples)
  for (uint8_t i = 0; i < NUM_SAMPLES - 1; i++) {
    for (uint8_t j = i + 1; j < NUM_SAMPLES; j++) {
      if (samples[j] < samples[i]) {
        int temp = samples[i];
        samples[i] = samples[j];
        samples[j] = temp;
      }
    }
  }

  long sum = 0;
  for (uint8_t i = 4; i < NUM_SAMPLES - 4; i++) {
    sum += samples[i];
  }
  return sum / (NUM_SAMPLES - 8);

}

// =====================================================
// SOIL MOISTURE CALCULATION
// =====================================================

float calculateMoisturePercent(int rawADC) {

  if (rawADC >= ADC_TABLE[0]) {
    return STD_PCT[0]; // 0.0%
  }
  if (rawADC <= ADC_TABLE[TABLE_SIZE - 1]) {
    return STD_PCT[TABLE_SIZE - 1]; // 100.0%
  }

  for (uint8_t i = 0; i < TABLE_SIZE - 1; i++) {
    if (rawADC <= ADC_TABLE[i] && rawADC >= ADC_TABLE[i + 1]) {
      float ratio = (float)(ADC_TABLE[i] - rawADC) / (float)(ADC_TABLE[i] - ADC_TABLE[i + 1]);
      return STD_PCT[i] + ratio * (STD_PCT[i + 1] - STD_PCT[i]);
    }
  }

  return 0.0f;
}

// =====================================================
// BATTERY VOLTAGE READING
// =====================================================

float Batt_Volt_Sense() {

  // const float Offset = 0.12;
  // long RawValue = 0;
  // const int ADCSamples = 100;

  // for (int i = 0; i < ADCSamples; i++) {

  //   RawValue += analogRead(BATT_VOLT_PIN);
  //   //delayMicroseconds(50);
  // }

  // RawValue /= ADCSamples;

  // float ADC_Volt = (RawValue * 3.3) / 4095.0;

  // // Voltage divider ratio: 3K / (30K + 3K)
  // float VoltSenseBuff = (ADC_Volt / 0.091) + Offset;

  // if (VoltSenseBuff <= 0.4) {
  //   VoltSenseBuff = 0;
  // }

  // return VoltSenseBuff;

  float Offset = 0.12;
  int RawValue=0;
  // int ADCSamples=50;OLD
  int ADCSamples=16;
  
  for(int i=0;i<ADCSamples;i++) // get 16-samples 
  {
    RawValue += analogRead(BATT_VOLT_PIN);
  }
  RawValue = RawValue/ADCSamples; // Average of 16-samples
  float ADC_Volt= (RawValue * 3.3) / 4095.0;  // Convert to voltage: Pico uses a 3.3V reference  after voltage divider
  float VoltSenseBuff = (ADC_Volt / 0.091)+ Offset; // before voltage divider, Voltage divider 3K/(30K+3K) = 0.0909V
  if(VoltSenseBuff <= 0.4)
  {
    VoltSenseBuff=0;
  }
   return VoltSenseBuff;
}

// =====================================================
// BATTERY PERCENTAGE
// =====================================================

float calculateBatteryPercentage(float voltage) { 

  if (voltage <= MIN_BATTERY_VOLTAGE) {
    return 0.0;
  }

  if (voltage >= MAX_BATTERY_VOLTAGE) {
    return 100.0;
  }

  return ((voltage - MIN_BATTERY_VOLTAGE) /
          (MAX_BATTERY_VOLTAGE - MIN_BATTERY_VOLTAGE)) * 100.0;
}

// =====================================================
// UPDATE LATEST SENSOR READING
// =====================================================

void collectMeasurement() {

  // Safety: excitation must be OFF before any measurement checks begin.
  analogWrite(FREQ_OUT_PIN, 0);
  digitalWrite(FREQ_OUT_PIN, LOW);

  if (isCharging()) {
    Serial.println("Charging detected: sensor reading skipped.");
    hasValidReading = false;
    return;
  }

  // int rawADC = readFilteredSoilADC();

  // latestADC = rawADC;

  // latestVoltage = (rawADC / ADC_MAX) * V_REF;

  // latestMoisture = calculateMoisturePercent(rawADC);


  int rawADC = readFilteredSoilADC();
  float voltage = (rawADC / 4095.0f) * 3.3f;
  latestMoisture = calculateMoisturePercent(rawADC);

  // Snap immediately to exact 0.0% in open air
  if (rawADC >= 3890) {
    smoothedMoisture = 0.0f;
  } else if (smoothedMoisture < 0.0f) {
    // First reading on boot jumps straight to current value
    smoothedMoisture = latestMoisture;
  } else {
    // Use fast alpha for >3% changes, slow alpha for small noise
    float diff = abs(latestMoisture - smoothedMoisture);
    float alpha = (diff > 3.0f) ? ALPHA_FAST : ALPHA_SLOW;
    smoothedMoisture = (alpha * latestMoisture) + ((1.0f - alpha) * smoothedMoisture);
  }



  latestBatteryVolt = Batt_Volt_Sense();

  latestBattery = calculateBatteryPercentage(latestBatteryVolt); 

  hasValidReading = true;

  Serial.println("\n========== SOIL READING ==========");

  Serial.print("Soil Raw ADC   : ");
  Serial.println(rawADC);

  Serial.print("Soil Voltage   : ");
  Serial.print(voltage, 4);
  Serial.println(" V");

  Serial.print("Soil Moisture  : ");
  Serial.print(latestMoisture, 2);
  Serial.println(" %");

  Serial.print("Battery Voltage: ");
  Serial.print(latestBatteryVolt, 1);
  Serial.println(" V");

  Serial.print("Battery Level  : ");
  Serial.print(latestBattery, 1);
  Serial.println(" %");

  Serial.println("==================================");
}

// =====================================================
// HTTP HEADER CONFIGURATION
// Adds "x-api-key" only when an API key is configured.
// =====================================================

void configureRequestHeaders() {

  if (strlen(API_KEY) > 0) {

    sendCommand("AT+QHTTPCFG=\"requestheader\",1", "OK", 3000);

    String header = String("x-api-key: ") + API_KEY;

    sendCommand(
      "AT+QHTTPCFG=\"header\",\"" + header + "\"",
      "OK", 3000
    );
  }
  else {
    sendCommand("AT+QHTTPCFG=\"requestheader\",0", "OK", 3000);
  }
}

// =====================================================
// PUSH ONE READING THROUGH EC200U HTTPS
// =====================================================

bool sendTelemetry(const String &messageType, bool allowWhileCharging = false) {

  if (isCharging() && !allowWhileCharging) {
    Serial.println("Charging detected: data upload skipped.");
    return false;
  }

  if (!modemReady) {
    Serial.println("EC200U is not ready.");
    return false;
  }

  if (!hasValidReading) {
    Serial.println("No valid sensor reading available.");
    return false;
  }

  String payload =
    "{\"serialNo\":\"" + String(SERIAL_NO) +
    "\",\"moisture\":" + String(latestMoisture, 2) +
    ",\"battery_voltage\":" + String(latestBatteryVolt, 1) +
    ",\"battery\":" + String(latestBattery, 1) +
    ",\"message\":\"" + escapeJSON(messageType) + "\"}";

  Serial.println("\n========== SENDING DATA ==========");
  Serial.println(payload);

  // ---------------------------------------------------
  // STEP 1: SET HTTPS URL
  // ---------------------------------------------------

  String url = TELEMETRY_URL;

  String urlCommand =
    "AT+QHTTPURL=" +
    String(url.length()) + ",60";

  if (!sendCommand(urlCommand, "CONNECT", 15000)) {

    Serial.println("HTTP URL prompt failed.");
    return false;
  }

  MODEM_SERIAL.print(url);

  String urlResponse = waitForToken("OK", 15000);

  if (urlResponse.indexOf("OK") < 0) {

    Serial.println("HTTP URL configuration failed.");
    return false;
  }

  // ---------------------------------------------------
  // STEP 2: START HTTPS POST
  // ---------------------------------------------------

  String postCommand =
    "AT+QHTTPPOST=" +
    String(payload.length()) + ",60,90";

  if (!sendCommand(postCommand, "CONNECT", 125000)) {

    Serial.println("HTTP POST data prompt failed.");
    return false;
  }

  // ---------------------------------------------------
  // STEP 3: SEND JSON PAYLOAD
  // ---------------------------------------------------

  Serial.println("\nSending JSON payload...");

  MODEM_SERIAL.print(payload);

  Serial.println("Payload transmitted.");

  // IMPORTANT:
  // Wait for the COMPLETE +QHTTPPOST result line.
  // Do not stop after receiving only "+QHTTPPOST:".

  String postResult =
    waitForResultLine("+QHTTPPOST:", 110000);

  if (postResult.length() == 0) {

    Serial.println("HTTP POST result timeout.");
    return false;
  }

  // Expected:
  // +QHTTPPOST: 0,200,<response_length>

 
int modemError = -1;
int httpStatus = -1;
int contentLength = 0;

int parsed = sscanf(
    postResult.c_str(),
    "+QHTTPPOST: %d,%d,%d",
    &modemError,
    &httpStatus,
    &contentLength
);

bool httpSuccess =
    (parsed >= 2 &&
     modemError == 0 &&
     httpStatus >= 200 &&
     httpStatus < 300);

if (!httpSuccess) {
    Serial.println("HTTP POST unsuccessful.");
    Serial.print("Modem error: ");
    Serial.println(modemError);
    Serial.print("HTTP status: ");
    Serial.println(httpStatus);
    return false;
}

Serial.println("\nHTTP POST SUCCESSFUL!");

Serial.print("HTTP Status Code: ");
Serial.println(httpStatus);

if (httpStatus == 201) {
    Serial.println("Server created the telemetry record.");
} else if (httpStatus == 200) {
    Serial.println("Server accepted the telemetry request.");
}

Serial.println("DATA SENT SUCCESSFULLY TO DATABASE");


  // ---------------------------------------------------
  // STEP 4: READ SERVER RESPONSE
  // ---------------------------------------------------

  if (!sendCommand(
    "AT+QHTTPREAD=60", "CONNECT", 15000)) {

    Serial.println("HTTP READ prompt failed.");
    return false;
  }

  String readResult = readHttpBody(30000);

  if (readResult.length() == 0) {

    Serial.println("HTTP response reading failed.");
    return false;
  }

  Serial.println("\nServer response read successfully.");

  Serial.println("DATA SENT SUCCESSFULLY TO NEON");

  Serial.println("==================================");

  return true;
}


// =====================================================
// EC200U POWER SUPPLY CONTROL (TRUE SHUTDOWN)
// GP10 switches the EC200U supply: HIGH = on, LOW = off.
// While the supply is off, GP0/GP1 (TX/RX) are driven LOW so the UART lines sit
// at a defined level and present a low impedance instead of floating.

// Re-attach the Pico UART to GP0 (TX) / GP1 (RX) after the modem is powered up.
void modemUartBegin() {
  MODEM_SERIAL.setTX(MODEM_TX_PIN);
  MODEM_SERIAL.setRX(MODEM_RX_PIN);
  MODEM_SERIAL.begin(115200);
}

// Park the UART pins LOW while the EC200U is unpowered.
void modemUartIdle() {
  MODEM_SERIAL.end();
  pinMode(MODEM_TX_PIN, OUTPUT);
  digitalWrite(MODEM_TX_PIN, LOW);
  pinMode(MODEM_RX_PIN, OUTPUT);
  digitalWrite(MODEM_RX_PIN, LOW);
}

// Cut the EC200U supply and park the UART.
void modemPowerOff() {
  pinMode(EC200U_POWER_PIN, OUTPUT);
  digitalWrite(EC200U_POWER_PIN, LOW);
  modemUartIdle();
  delay(MODEM_SLEEP_SETTLE_MS);
}

// Restore the EC200U supply and bring the UART back up.
void modemPowerOn() {
  pinMode(EC200U_POWER_PIN, OUTPUT);
  digitalWrite(EC200U_POWER_PIN, HIGH);
  delay(MODEM_WAKE_SETTLE_MS);
  modemUartBegin();
}

// =====================================================
// EC200U SHUTDOWN / BOOT CONTROL
bool putModemToSleep() {
  Serial.println("\nPowering down EC200U (GP10 LOW)...");
  modemPowerOff();
  modemSleeping = true;
  Serial.println("EC200U supply cut; Pico W continues timing.");
  return true;
}

bool wakeModem() {
  Serial.println("\nPowering up EC200U (GP10 HIGH)...");
  modemPowerOn();

  // A power cut clears the SIM/PDP/HTTPS context, so re-run the full init.
  modemReady = initializeModem();
  if (!modemReady) {
    Serial.println("EC200U failed to initialize after power-up.");
    return false;
  }

  modemSleeping = false;
  Serial.println("EC200U powered up and re-initialized.");
  return true;
}

// Upload a charging marker even while the charger is connected. The modem is
// powered down between uploads, so it is booted just for this message.
bool reportChargingStatus(const char *messageType) {
  if (!modemReady || modemSleeping) {
    if (!wakeModem()) {
      Serial.println("Could not boot EC200U for the charging-status upload.");
      return false;
    }
  }
  return sendTelemetry(String(messageType), true);
}

// =====================================================
// EC200U NETWORK TIME AND NEXT UTC SCHEDULE
// QLTS timezone offset is in 15-minute units, e.g. +22 = UTC+05:30.
bool getNetworkUtcEpoch(int64_t &utcEpoch) {
  MODEM_SERIAL.println("AT+QLTS=1");
  String response = waitForToken("OK", 5000);
  int pos = response.indexOf("+QLTS:");
  if (pos < 0) return false;
  int q1 = response.indexOf('"', pos);
  int q2 = response.indexOf('"', q1 + 1);
  if (q1 < 0 || q2 < 0) return false;

  String value = response.substring(q1 + 1, q2);
  if (value.length() < 22) return false;

  NetworkTime t;
  t.year = value.substring(0, 4).toInt();
  t.month = value.substring(5, 7).toInt();
  t.day = value.substring(8, 10).toInt();
  t.hour = value.substring(11, 13).toInt();
  t.minute = value.substring(14, 16).toInt();
  t.second = value.substring(17, 19).toInt();
  if (t.year < 2020 || t.month < 1 || t.month > 12 ||
      t.day < 1 || t.day > 31 || t.hour > 23 ||
      t.minute > 59 || t.second > 59) return false;

  int signPos = -1;
  for (int i = 19; i < value.length(); i++) {
    if (value[i] == '+' || value[i] == '-') { signPos = i; break; }
  }
  if (signPos < 0 || signPos + 2 >= value.length()) return false;
  int quarters = value.substring(signPos + 1, signPos + 3).toInt();
  int offsetSeconds = quarters * 900;
  if (value[signPos] == '-') offsetSeconds = -offsetSeconds;

  // QLTS includes the local timezone offset in 15-minute units.
  // Convert the reported local time to UTC by subtracting that offset.
  utcEpoch = toUnixUtc(t) - offsetSeconds;
  Serial.print("QLTS time: ");
  Serial.println(value);
  Serial.println("Network time converted to UTC.");
  return true;
}

// Return the current UTC epoch using the last network time plus Pico W millis().
int64_t getPicoUtcEpoch() {
  if (!utcClockValid) return 0;

  uint32_t elapsedMillis = millis() - utcBaseMillis;
  return utcBaseEpoch + (int64_t)(elapsedMillis / 1000UL);
}

// Print the maintained UTC clock every 5 seconds.
// This function does not send commands to or wake the EC200U.
void printPicoUtcTime() {
  if (!utcClockValid) return;

  uint32_t nowMillis = millis();
  if ((uint32_t)(nowMillis - lastUtcPrintMillis) < UTC_PRINT_INTERVAL_MS) {
    return;
  }

  lastUtcPrintMillis = nowMillis;

  time_t currentEpoch = (time_t)getPicoUtcEpoch();
  struct tm *utcTime = gmtime(&currentEpoch);

  if (utcTime == nullptr) {
    Serial.println("[PICO UTC] Time conversion failed."); 
    return;
  }

  char timeBuffer[30];
  snprintf(
    timeBuffer,
    sizeof(timeBuffer),
    "%04d-%02d-%02d %02d:%02d:%02d UTC",
    utcTime->tm_year + 1900,
    utcTime->tm_mon + 1,
    utcTime->tm_mday,
    utcTime->tm_hour,
    utcTime->tm_min,
    utcTime->tm_sec
  );

  Serial.print("[PICO UTC] ");
  Serial.println(timeBuffer); //remove
}

bool armNextUtcUpload() {
  int64_t nowUtc;
  if (!getNetworkUtcEpoch(nowUtc)) return false;

  // Synchronize the Pico W clock to the latest UTC time from EC200U.
  utcBaseEpoch = nowUtc;
  utcBaseMillis = millis();
  lastUtcPrintMillis = utcBaseMillis;
  utcClockValid = true;

  Serial.print("[PICO UTC] Clock synchronized: ");
  time_t syncEpoch = (time_t)utcBaseEpoch;
  struct tm *syncTime = gmtime(&syncEpoch);
  if (syncTime != nullptr) {
    char syncBuffer[30];
    snprintf(
      syncBuffer,
      sizeof(syncBuffer),
      "%04d-%02d-%02d %02d:%02d:%02d UTC",
      syncTime->tm_year + 1900,
      syncTime->tm_mon + 1,
      syncTime->tm_mday,
      syncTime->tm_hour,
      syncTime->tm_min,
      syncTime->tm_sec
    );
    Serial.println(syncBuffer);
  } else {
    Serial.println("time conversion failed");
  }

  const int64_t intervalSeconds = (int64_t)UPLOAD_INTERVAL_MINUTES * 60LL;
  int64_t nextUtc = ((nowUtc / intervalSeconds) + 1) * intervalSeconds;
  uint32_t waitSeconds = (uint32_t)(nextUtc - nowUtc);
  scheduledWakeMillis = millis() + waitSeconds * 1000UL;
  scheduleArmed = true;
  Serial.print("Next scheduled upload in ");
  Serial.print(waitSeconds);
  Serial.println(" seconds.");
  return true;
}

// =====================================================
// MODEM INITIALIZATION
// =====================================================

// Wait for the EC200U to boot and respond to AT.
bool waitForModemReady() {
  Serial.println("\nWaiting for EC200U AT communication...");

  while (MODEM_SERIAL.available()) MODEM_SERIAL.read();

  const uint8_t MAX_AT_ATTEMPTS = 30;

  for (uint8_t attempt = 1; attempt <= MAX_AT_ATTEMPTS; attempt++) {
    Serial.print("AT communication attempt ");
    Serial.print(attempt);
    Serial.print("/");
    Serial.println(MAX_AT_ATTEMPTS);

    MODEM_SERIAL.println("AT");
    String response = waitForToken("OK", 2000);

    if (response.indexOf("OK") >= 0 &&
        response.indexOf("ERROR") < 0) {
      Serial.println("EC200U AT communication successful.");
      sendCommand("ATE0", "OK", 3000); // Disable command echo
      sendCommand("AT+CMEE=2", "OK", 3000); // Verbose modem errors
      return true;
    }

    while (MODEM_SERIAL.available()) MODEM_SERIAL.read();
    delay(1000);
  }

  Serial.println("AT communication failed.");
  Serial.println("Check modem supply, common GND, UART wiring, level shifting and baud rate.");
  return false;
}

// Wait until the SIM reports READY.
bool waitForSIMReady() {
  Serial.println("\nChecking SIM readiness...");

  for (uint8_t attempt = 1; attempt <= 20; attempt++) {
    MODEM_SERIAL.println("AT+CPIN?");
    String response = waitForToken("OK", 3000);

    if (response.indexOf("+CPIN: READY") >= 0) {
      Serial.println("SIM READY.");
      return true;
    }

    Serial.print("SIM not ready, attempt ");
    Serial.println(attempt);
    delay(2000);
  }

  Serial.println("SIM readiness timeout. Check SIM insertion, PIN and SIM status.");
  return false;
}

// CEREG status: 1 = registered home, 5 = registered roaming.
bool waitForNetworkRegistration() {
  Serial.println("\nWaiting for LTE network registration...");

  for (uint8_t attempt = 1; attempt <= 60; attempt++) {
    MODEM_SERIAL.println("AT+CEREG?");
    String response = waitForToken("OK", 5000);

    int pos = response.indexOf("+CEREG:");
    if (pos >= 0) {
      int comma = response.indexOf(',', pos);
      if (comma >= 0) {
        int statusStart = comma + 1;
        while (statusStart < (int)response.length() &&
               response[statusStart] == ' ') statusStart++;

        int status = response.substring(statusStart).toInt();

        if (status == 1 || status == 5) {
          Serial.println("LTE NETWORK REGISTERED.");
          return true;
        }

        Serial.print("Network registration status: ");
        Serial.println(status);
      }
    }

    Serial.print("Network registration attempt ");
    Serial.print(attempt);
    Serial.println("/60");
    delay(5000);
  }

  Serial.println("LTE NETWORK REGISTRATION FAILED.");
  return false;
}

bool checkNetworkSignal() {
  Serial.println("\nChecking signal quality...");
  MODEM_SERIAL.println("AT+CSQ");
  String response = waitForToken("OK", 3000);

  int pos = response.indexOf("+CSQ:");
  if (pos < 0) {
    Serial.println("Unable to read signal quality.");
    return false;
  }

  int comma = response.indexOf(',', pos);
  int rssi = response.substring(pos + 5, comma).toInt();

  Serial.print("CSQ RSSI value: ");
  Serial.println(rssi);

  if (rssi == 99) {
    Serial.println("Signal strength is unknown.");
  } else if (rssi <= 5) {
    Serial.println("Warning: signal is very weak.");
  }

  return true;
}

// Establish or verify PDP context 1.
bool establishPDPConnection() {
  Serial.println("\nChecking PDP/mobile data connection...");

  MODEM_SERIAL.println("AT+QIACT?");
  String response = waitForToken("OK", 5000);

  if (response.indexOf("+QIACT: 1,1,1") >= 0) {
    Serial.println("PDP context 1 is already active.");
    return true;
  }

  Serial.println("Configuring Airtel APN...");
  if (!sendCommand(
        "AT+QICSGP=1,1,\"airtelgprs.com\",\"\",\"\",0",
        "OK", 5000)) {
    Serial.println("APN configuration failed.");
    return false;
  }

  for (uint8_t attempt = 1; attempt <= 3; attempt++) {
    Serial.print("PDP activation attempt ");
    Serial.print(attempt);
    Serial.println("/3");

    sendCommand("AT+QIDEACT=1", "OK", 10000); // Ignore if already inactive

    if (sendCommand("AT+QIACT=1", "OK", 60000)) {
      MODEM_SERIAL.println("AT+QIACT?");
      response = waitForToken("OK", 5000);

      if (response.indexOf("+QIACT: 1,1,1") >= 0) {
        Serial.println("PDP / INTERNET CONNECTION SUCCESSFUL.");
        return true;
      }
    }

    delay(3000);
  }

  Serial.println("PDP activation failed. Check APN, data plan and network registration.");
  return false;
}

// Configure HTTPS. The modem's default SSL protocol version is retained.
// This avoids forcing sslversion=4, which your modem firmware rejected.
bool initializeHTTPS() {
  Serial.println("\nChecking supported SSL configuration...");
  MODEM_SERIAL.println("AT+QSSLCFG=?");
  String capabilityResponse = waitForToken("OK", 7000);
  Serial.println("\nSSL capability response:");
  Serial.println(capabilityResponse);

  Serial.println("\nConfiguring SSL context...");

  // Do not force AT+QSSLCFG="sslversion",1,4.
  // Keep the modem firmware's default SSL version because command value 4
  // returned ERROR on the user's modem.
  if (!sendCommand(
        "AT+QSSLCFG=\"ciphersuite\",1,0xFFFF",
        "OK", 5000)) {
    Serial.println("Cipher-suite configuration failed.");
    return false;
  }

  // Test setting only. This disables certificate verification.
  // For production, configure the server CA certificate and use seclevel=1/2
  // according to the EC200U firmware's supported settings.
  if (!sendCommand(
        "AT+QSSLCFG=\"seclevel\",1,0",
        "OK", 5000)) {
    Serial.println("SSL security-level configuration failed.");
    return false;
  }

  // SNI is needed by many HTTPS hosts using virtual hosting.
  if (!sendCommand(
        "AT+QSSLCFG=\"sni\",1,1",
        "OK", 5000)) {
    Serial.println("SNI configuration failed.");
    return false;
  }

  if (!sendCommand(
        "AT+QHTTPCFG=\"contextid\",1",
        "OK", 5000)) return false;

  if (!sendCommand(
        "AT+QHTTPCFG=\"sslctxid\",1",
        "OK", 5000)) return false;

  if (!sendCommand(
        "AT+QHTTPCFG=\"contenttype\",4",
        "OK", 5000)) return false;

  configureRequestHeaders();

  Serial.println("HTTPS configuration completed.");
  return true;
}

// Full modem initialization sequence.
bool initializeModem() {
  Serial.println("\n========================================");
  Serial.println("SOILMETER M1 - EC200U INITIALIZATION");
  Serial.println("========================================");

  delay(1000);

  // 1. UART / AT communication
  if (!waitForModemReady()) return false;

  // 2. SIM readiness
  if (!waitForSIMReady()) return false;

  // 3. Signal quality (informational; weak signal is not an automatic failure)
  checkNetworkSignal();

  // 4. LTE registration
  if (!waitForNetworkRegistration()) return false;

  // 5. Operator information
  sendCommand("AT+COPS?", "OK", 10000);

  // 6. Automatic network time-zone update
  sendCommand("AT+CTZU=1", "OK", 5000);

  // 7. Packet data / internet
  if (!establishPDPConnection()) return false;

  // 8. HTTPS configuration
  if (!initializeHTTPS()) return false;

  // 9. Wait for valid network time and synchronize Pico UTC clock.
  Serial.println("\nWaiting for network UTC time...");
  int64_t utcEpoch = 0;
  bool timeReady = false;

  for (uint8_t attempt = 1; attempt <= 10; attempt++) {
    MODEM_SERIAL.println("AT+QLTS=1");
    String response = waitForToken("OK", 7000);

    // Parse using the existing function's expected modem response path.
    int pos = response.indexOf("+QLTS:");
    if (pos >= 0) {
      int q1 = response.indexOf('"', pos);
      int q2 = response.indexOf('"', q1 + 1);

      if (q1 >= 0 && q2 > q1) {
        String value = response.substring(q1 + 1, q2);
        if (value.length() >= 22) {
          NetworkTime t;
          t.year   = value.substring(0, 4).toInt();
          t.month  = value.substring(5, 7).toInt();
          t.day    = value.substring(8, 10).toInt();
          t.hour   = value.substring(11, 13).toInt();
          t.minute = value.substring(14, 16).toInt();
          t.second = value.substring(17, 19).toInt();

          int signPos = -1;
          for (int i = 19; i < (int)value.length(); i++) {
            if (value[i] == '+' || value[i] == '-') {
              signPos = i;
              break;
            }
          }

          if (signPos >= 0 && signPos + 2 < (int)value.length()) {
            int quarters = value.substring(signPos + 1, signPos + 3).toInt();
            int offsetSeconds = quarters * 900;
            if (value[signPos] == '-') offsetSeconds = -offsetSeconds;

            if (t.year >= 2020 && t.month >= 1 && t.month <= 12 &&
                t.day >= 1 && t.day <= 31 && t.hour <= 23 &&
                t.minute <= 59 && t.second <= 59) {
              utcEpoch = toUnixUtc(t) - offsetSeconds;

              utcBaseEpoch = utcEpoch;
              utcBaseMillis = millis();
              lastUtcPrintMillis = utcBaseMillis;
              utcClockValid = true;

              Serial.print("Network time: ");
              Serial.println(value);
              Serial.println("Pico W UTC clock synchronized.");
              timeReady = true;
            }
          }
        }
      }
    }

    if (timeReady) break;

    Serial.print("UTC synchronization attempt ");
    Serial.print(attempt);
    Serial.println("/10 failed; retrying in 30 seconds.");
    delay(30000);
  }

  if (!timeReady) {
    Serial.println("NETWORK UTC TIME NOT AVAILABLE.");
    return false;
  }

  Serial.println("\n========================================");
  Serial.println("EC200U INITIALIZATION SUCCESSFUL");
  Serial.println("AT COMMUNICATION : OK");
  Serial.println("SIM              : READY");
  Serial.println("LTE NETWORK      : REGISTERED");
  Serial.println("PDP / INTERNET   : CONNECTED");
  Serial.println("HTTPS            : CONFIGURED");
  Serial.println("UTC TIME         : SYNCHRONIZED");
  Serial.println("========================================");

  return true;
}

// =====================================================
// SETUP
void setup() {
  Serial.begin(115200);
  delay(2000);

  pinMode(CHARGE_STATUS_PIN, INPUT); // External circuit drives LOW/HIGH

  // EC200U supply (GP10) starts OFF; the UART pins are held LOW until power-up.
  pinMode(EC200U_POWER_PIN, OUTPUT);
  digitalWrite(EC200U_POWER_PIN, LOW);
  modemUartIdle();

  initializeSensor();
  Serial.println("\nSOILMETER M1 - CHARGE-AWARE SCHEDULED MODE");

  if (isCharging()) {
    Serial.println("Charging mode detected at startup.");
    Serial.println("Sensor reading and data upload are paused until charging ends.");
    // Keep the modem unpowered while charging.
    modemSleeping = true;
    return;
  }

  modemPowerOn();
  modemReady = initializeModem();
  if (!modemReady) {
    Serial.println("MODEM INITIALIZATION FAILED.");
    return;
  }

  Serial.println("\nInitial startup sequence started.");
  Serial.println("Waiting 10 seconds before the first sensor reading...");
  for (uint32_t elapsed = 0; elapsed < 10000UL; elapsed += 250UL) {
    if (isCharging()) {
      Serial.println("Charging started during startup wait. Pausing operation.");
      putModemToSleep();
      scheduleArmed = false;
      return;
    }
    delay(250);
  }

  collectMeasurement();
  if (!isCharging() && hasValidReading) {
    if (sendTelemetry("Initial startup reading")) {
      Serial.println("Initial startup reading uploaded successfully.");
    } else {
      Serial.println("Initial startup reading upload failed.");
    }
  }

  while (!isCharging() && !armNextUtcUpload()) {
    Serial.println("Waiting for valid network time...");
    delay(NETWORK_TIME_RETRY_MS);
  }

  if (isCharging()) {
    Serial.println("Charging detected. Entering paused mode.");
    scheduleArmed = false;
    putModemToSleep();
    return;
  }

  putModemToSleep();
}

// =====================================================
// MAIN LOOP
// =====================================================
void loop() {
  //printPicoUtcTime(); //OLD

  // CHARGING: stop all sensor readings and scheduled uploads.
  if (isCharging()) {
    if (scheduleArmed) {
      scheduleArmed = false;
      Serial.println("Charging detected. Scheduled uploads paused.");
    }

    // Mark the start of a charging session once, so the dashboard can time it.
    if (!chargingReported) {
      chargingReported = true; // attempt once per session, no repeated power cycles
      Serial.println("Charging detected. Uploading the charging-status marker...");
      reportChargingStatus(CHARGING_START_MESSAGE);
    }

    if (modemReady && !modemSleeping) {
      putModemToSleep();
    }

    delay(250);
    return;
  }

  // NORMAL OPERATION: initialize the modem if startup was paused by charging
  // or if modem initialization previously failed.
  if (!modemReady) {
    Serial.println("Normal power mode detected. Starting modem initialization...");
    modemPowerOn();
    modemReady = initializeModem();
    if (!modemReady) {
      Serial.println("Modem initialization failed; retrying in 10 seconds.");
      delay(10000);
      return;
    }

    Serial.println("Waiting 10 seconds before the first normal-mode reading...");
    for (uint32_t elapsed = 0; elapsed < 10000UL; elapsed += 250UL) {
      if (isCharging()) {
        Serial.println("Charging started. Returning to paused mode.");
        putModemToSleep();
        delay(250);
        return;
      }
      delay(250);
    }

    if (!isCharging()) {
      collectMeasurement();
      if (!isCharging() && hasValidReading) {
        sendTelemetry(
          chargingReported ? CHARGING_END_MESSAGE
                           : "Normal operation resumed after charging");
      }
    }
    chargingReported = false;

    if (!isCharging()) {
      while (!isCharging() && !armNextUtcUpload()) {
        Serial.println("Waiting for valid network time...");
        delay(NETWORK_TIME_RETRY_MS);
      }
    }

    if (isCharging()) {
      scheduleArmed = false;
      putModemToSleep();
      return;
    }

    putModemToSleep();
    return;
  }

  // Charging ended after a scheduled operation was paused.
  // Wake the modem, take a fresh reading, upload it, then resume the UTC schedule.
  if (!scheduleArmed) {
    if (modemSleeping && !wakeModem()) {
      Serial.println("Could not wake EC200U after charging. Retrying...");
      delay(3000);
      return;
    }

    Serial.println("Charging ended. Waiting 10 seconds before a fresh reading...");
    for (uint32_t elapsed = 0; elapsed < 10000UL; elapsed += 250UL) {
      if (isCharging()) {
        Serial.println("Charging resumed. Pausing operation again.");
        putModemToSleep();
        delay(250);
        return;
      }
      delay(250);
    }

    if (!isCharging()) {
      collectMeasurement();
      if (!isCharging() && hasValidReading) {
        const char *resumeMessage =
          chargingReported ? CHARGING_END_MESSAGE
                           : "Normal operation resumed after charging";
        if (sendTelemetry(resumeMessage)) {
          Serial.println("Resume reading uploaded successfully.");
        } else {
          Serial.println("Resume reading upload failed.");
        }
      }
    }
    chargingReported = false;

    if (!isCharging()) {
      while (!isCharging() && !armNextUtcUpload()) {
        Serial.println("Network time sync failed; retrying in 5 seconds.");
        delay(5000);
      }
    }

    if (isCharging()) {
      scheduleArmed = false;
      putModemToSleep();
      return;
    }

    putModemToSleep();
    return;
  }

  // Pico W tracks UTC while EC200U sleeps.
  if ((int32_t)(millis() - scheduledWakeMillis) < 0) {
    delay(1000);
    return;
  }

  scheduleArmed = false;

  // Re-check charging immediately before waking the modem.
  if (isCharging()) {
    Serial.println("Charging detected before scheduled upload. Skipping.");
    return;
  }

  if (wakeModem()) {
    if (!isCharging()) {
      collectMeasurement();
    }

    if (!isCharging() && hasValidReading) {
      if (sendTelemetry("Automatic scheduled UTC upload")) {
        Serial.println("Scheduled upload completed.");
      } else {
        Serial.println("Scheduled upload failed.");
      }
    } else {
      Serial.println("Charging detected. Scheduled reading/upload cancelled.");
    }
  } else {
    Serial.println("Could not wake EC200U; upload missed.");
  }

  if (isCharging()) {
    putModemToSleep();
    return;
  }

  while (!isCharging() && !armNextUtcUpload()) {
    Serial.println("Network time sync failed; retrying in 5 seconds.");
    delay(5000);
  }

  if (isCharging()) {
    scheduleArmed = false;
    putModemToSleep();
    return;
  }

  putModemToSleep();
}
