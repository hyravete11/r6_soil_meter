/*
 * SoilMeter M1 - Soil Moisture + Battery + LTE Cloud Upload
 * Board: Raspberry Pi Pico W (RP2040) + Quectel EC200U (LTE Cat 1)
 *
 * Updated for the new web application (https://soil-meter.netlify.app):
 *   POST /api/telemetry          -> push a reading (serialNo, moisture, battery, message)
 *   GET  /api/telemetry/request  -> poll for the "Read now" requests queued on the dashboard
 *
 * The meter now runs BOTH modes at the same time:
 *   1. AUTO      : scheduled upload aligned to UTC clock boundaries (AT+QLTS).
 *   2. READ NOW  : the dashboard queues a request, the meter polls for it, takes a
 *                  fresh reading and pushes it (the push also fulfils the request).
 *   3. MANUAL    : press the button on GP14 to push immediately.
 *   4. SMS       : an authorised SMS ("SOILMETER:READ:<id>") raises the EC200U
 *                  MAIN_RI line on GP2, which triggers a fresh reading + upload.
 *
 * Sensor logic (12-bit ADC table + battery divider) comes from Soil_Sensor.ino:
 *   Battery minimum : 6.50 V      Battery maximum : 8.25 V     Charging : > 8.33 V
 *
 * Wiring (EC200U UART is 1.8 V -> use a level shifter):
 *   EC200U TXD -> GP1 (Serial1 RX)     EC200U RXD -> GP0 (Serial1 TX)
 *   GND <-> GND                        VCC -> 3.8-4.2 V, >= 2 A (NOT the Pico 5V pin)
 *   Soil sensor AO -> GP26 (ADC0)      Battery divider -> GP27 (ADC1)
 */

#include <Arduino.h>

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
#define BUTTON_PIN     14      // Manual "push now" button (to GND)
#define RI_PIN          2      // EC200U MAIN_RI, active LOW (pulses when an SMS arrives)

#define MODEM_SERIAL   Serial1 // EC200U UART (TX = GP0, RX = GP1)

// =====================================================
// IDENTITY / CLOUD CONFIGURATION
// =====================================================

// Must already exist in the devices table (dashboard "Add device").
const char SERIAL_NO[] = "R6L-SMS1-0001";

// Must match the server's TELEMETRY_API_KEY. Keep it empty ("") when the
// deployment does not enforce an API key.
const char API_KEY[] = "";

const char TELEMETRY_URL[] = "https://soil-meter.netlify.app/api/telemetry";
const char REQUEST_URL[]   = "https://soil-meter.netlify.app/api/telemetry/request";

// =====================================================
// SMS CONFIGURATION
// =====================================================

// TODO(maintainer): fill in the ONE phone number allowed to trigger an SMS read.
// Use the exact format the modem reports in +CMGL, including the leading '+'
// and country code, for example "+9198XXXXXXXX".
// While this is left empty ("") ALL incoming SMS are rejected.
const char AUTHORIZED_PHONE_NUMBER[] = "";

// Every valid SMS body must begin with this prefix, e.g. "SOILMETER:READ:123".
const char SMS_COMMAND_PREFIX[] = "SOILMETER:READ:";

// =====================================================
// SENSOR CONFIGURATION
// =====================================================

const float V_REF   = 3.3f;
const float ADC_MAX = 4095.0f;   // 12-bit ADC

// Excitation
const uint32_t EXCITATION_FREQ_HZ = 40000;
const uint16_t SETTLING_TIME_MS   = 15;
const uint8_t  NUM_SAMPLES        = 32;

// Soil calibration table: raw 12-bit ADC -> standard moisture %
const int    ADC_TABLE[] = {3892, 3890, 2505, 2207, 2158};
const float  STD_PCT[]   = {0.0,  7.5,  22.9, 62.1, 100.0};
const uint8_t TABLE_SIZE = sizeof(ADC_TABLE) / sizeof(ADC_TABLE[0]);

// Battery limits
const float MIN_BATTERY_VOLTAGE = 6.50f;
const float MAX_BATTERY_VOLTAGE = 8.25f;
const float CHARGING_VOLTAGE    = 8.33f;

// =====================================================
// TIMING CONFIGURATION
// =====================================================

// Read the sensor every 10 seconds.
const unsigned long SAMPLE_INTERVAL = 10000UL;

// Poll the dashboard for a pending "Read now" request.
const unsigned long READ_REQUEST_POLL_INTERVAL = 15000UL;

const unsigned long CLOCK_POLL_INTERVAL      = 1000UL;
const unsigned long TIME_SYNC_RETRY_INTERVAL = 30000UL;

// Time allowed for the modem to come out of sleep before we read SMS.
const unsigned long SMS_MODEM_WAKE_DELAY_MS  = 1500UL;

// =====================================================
// AUTOMATIC UPLOAD SCHEDULE
// Choose ONLY one: 1, 2, 30, or 60 minutes.
// The schedule is aligned to UTC clock boundaries,
// not measured from the previous upload time.
// Examples for 2 minutes: 12:00, 12:02, 12:04...
// =====================================================

#define UPLOAD_INTERVAL_MINUTES 1

static_assert(
  UPLOAD_INTERVAL_MINUTES == 1 ||
  UPLOAD_INTERVAL_MINUTES == 2 ||
  UPLOAD_INTERVAL_MINUTES == 30 ||
  UPLOAD_INTERVAL_MINUTES == 60,
  "UPLOAD_INTERVAL_MINUTES must be 1, 2, 30, or 60"
);

// =====================================================
// GLOBAL VARIABLES
// =====================================================

float latestMoisture    = 0.0;
float latestBattery     = 0.0;
float latestADC         = 0.0;
float latestVoltage     = 0.0;
float latestBatteryVolt = 0.0;

bool hasValidReading = false;
bool modemReady      = false;

// Set by riWakeISR() when the modem pulses MAIN_RI (new SMS on GP2).
volatile bool smsWakeRequested = false;

unsigned long lastSampleTime       = 0;
unsigned long lastRequestPollTime  = 0;
unsigned long lastClockPollTime    = 0;
unsigned long lastTimeSyncWarning  = 0;

// Identifies the exact UTC minute already handled.
// 64-bit value avoids collisions between dates.
uint64_t lastScheduledSlotKey = 0;
bool haveHandledScheduledSlot = false;

// Button debounce
bool lastButtonReading = HIGH;
bool stableButtonState = HIGH;
unsigned long lastDebounceTime = 0;
const unsigned long DEBOUNCE_TIME = 50;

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
// SENSOR INITIALIZATION
// =====================================================

void initializeSensor() {

  pinMode(FREQ_OUT_PIN, OUTPUT);
  digitalWrite(FREQ_OUT_PIN, LOW);

  analogReadResolution(12);

  analogWriteFreq(EXCITATION_FREQ_HZ);
  analogWriteRange(255);

  pinMode(BUTTON_PIN, INPUT_PULLUP);

  Serial.println("Sensor initialized (12-bit ADC, 40 kHz excitation).");
}

// =====================================================
// READ SOIL RAW ADC (trimmed mean)
// =====================================================

int readFilteredSoilADC() {

  analogWrite(FREQ_OUT_PIN, 128);
  delay(SETTLING_TIME_MS);

  int samples[NUM_SAMPLES];

  for (uint8_t i = 0; i < NUM_SAMPLES; i++) {

    samples[i] = analogRead(ADC_IN_PIN);
    delayMicroseconds(100);
  }

  digitalWrite(FREQ_OUT_PIN, LOW);

  // Sort samples (ascending)
  for (uint8_t i = 0; i < NUM_SAMPLES - 1; i++) {

    for (uint8_t j = i + 1; j < NUM_SAMPLES; j++) {

      if (samples[j] < samples[i]) {

        int temp = samples[i];
        samples[i] = samples[j];
        samples[j] = temp;
      }
    }
  }

  // Trimmed mean: drop 4 lowest and 4 highest samples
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
    return STD_PCT[0];
  }

  if (rawADC <= ADC_TABLE[TABLE_SIZE - 1]) {
    return STD_PCT[TABLE_SIZE - 1];
  }

  for (uint8_t i = 0; i < TABLE_SIZE - 1; i++) {

    if (rawADC <= ADC_TABLE[i] &&
        rawADC >= ADC_TABLE[i + 1]) {

      float ratio =
        (float)(ADC_TABLE[i] - rawADC) /
        (float)(ADC_TABLE[i] - ADC_TABLE[i + 1]);

      return STD_PCT[i] +
             ratio * (STD_PCT[i + 1] - STD_PCT[i]);
    }
  }

  return 0.0;
}

// =====================================================
// BATTERY VOLTAGE READING
// =====================================================

float Batt_Volt_Sense() {

  const float Offset = 0.12;
  long RawValue = 0;
  const int ADCSamples = 20;

  for (int i = 0; i < ADCSamples; i++) {

    RawValue += analogRead(BATT_VOLT_PIN);
    delayMicroseconds(100);
  }

  RawValue /= ADCSamples;

  float ADC_Volt = (RawValue * 3.3) / 4095.0;

  // Voltage divider ratio: 3K / (30K + 3K)
  float VoltSenseBuff = (ADC_Volt / 0.091) + Offset;

  if (VoltSenseBuff <= 0.4) {
    VoltSenseBuff = 0;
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

  int rawADC = readFilteredSoilADC();

  latestADC = rawADC;

  latestVoltage = (rawADC / ADC_MAX) * V_REF;

  latestMoisture = calculateMoisturePercent(rawADC);

  latestBatteryVolt = Batt_Volt_Sense();

  latestBattery = calculateBatteryPercentage(latestBatteryVolt);

  hasValidReading = true;

  Serial.println("\n========== SOIL READING ==========");

  Serial.print("Soil Raw ADC   : ");
  Serial.println(rawADC);

  Serial.print("Soil Voltage   : ");
  Serial.print(latestVoltage, 4);
  Serial.println(" V");

  Serial.print("Soil Moisture  : ");
  Serial.print(latestMoisture, 2);
  Serial.println(" %");

  Serial.print("Battery Voltage: ");
  Serial.print(latestBatteryVolt, 2);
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

bool sendTelemetry(const String &messageType) {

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
    ",\"battery\":" + String(latestBattery, 1) +
    ",\"battery_voltage\":" + String(latestBatteryVolt, 2) +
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

  bool httpSuccess =
    postResult.indexOf("+QHTTPPOST: 0,200") >= 0;

  if (!httpSuccess) {

    Serial.println("HTTP POST unsuccessful.");
    Serial.println("Check the complete modem result above.");

    return false;
  }

  Serial.println("\nHTTP POST successful: HTTP 200/201");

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
// POLL FOR A "READ NOW" REQUEST
// GET /api/telemetry/request?serialNo=<serial>
// Returns true when the server reports a pending request.
// =====================================================

bool pollForReadRequest() {

  if (!modemReady) {
    return false;
  }

  String url =
    String(REQUEST_URL) + "?serialNo=" + String(SERIAL_NO);

  // ---------------------------------------------------
  // STEP 1: SET HTTPS URL
  // ---------------------------------------------------

  String urlCommand =
    "AT+QHTTPURL=" + String(url.length()) + ",60";

  if (!sendCommand(urlCommand, "CONNECT", 15000)) {

    Serial.println("Request poll: URL prompt failed.");
    return false;
  }

  MODEM_SERIAL.print(url);

  String urlResponse = waitForToken("OK", 15000);

  if (urlResponse.indexOf("OK") < 0) {

    Serial.println("Request poll: URL configuration failed.");
    return false;
  }

  // ---------------------------------------------------
  // STEP 2: HTTPS GET
  // ---------------------------------------------------

  MODEM_SERIAL.println("AT+QHTTPGET=60");

  String getResult = waitForResultLine("+QHTTPGET:", 70000);

  if (getResult.length() == 0 ||
      getResult.indexOf("+QHTTPGET: 0,200") < 0) {

    Serial.println("Request poll: HTTP GET failed.");
    return false;
  }

  // ---------------------------------------------------
  // STEP 3: READ RESPONSE BODY
  // Pending   : {"request":{"id":...}}
  // No request: {"request":null}
  // ---------------------------------------------------

  if (!sendCommand("AT+QHTTPREAD=60", "CONNECT", 15000)) {

    Serial.println("Request poll: HTTP READ prompt failed.");
    return false;
  }

  String body = readHttpBody(70000);

  if (body.length() == 0) {

    Serial.println("Request poll: empty response.");
    return false;
  }

  bool requested = body.indexOf("\"request\":{") >= 0;

  Serial.println(
    requested
      ? "Read-now request is pending."
      : "No pending read-now request."
  );

  return requested;
}

// =====================================================
// READ-NOW HANDLER
// =====================================================

void checkReadRequests() {

  unsigned long now = millis();

  if (now - lastRequestPollTime < READ_REQUEST_POLL_INTERVAL) {
    return;
  }

  lastRequestPollTime = now;

  if (!pollForReadRequest()) {
    return;
  }

  Serial.println("\n==================================");
  Serial.println("READ-NOW REQUEST RECEIVED");
  Serial.println("Taking a fresh reading...");

  collectMeasurement();

  if (sendTelemetry("On-demand read request")) {
    Serial.println("Read-now upload completed.");
  }
  else {
    Serial.println(
      "Read-now upload failed. The request stays queued "
      "and will be retried on the next poll."
    );
  }
}

// =====================================================
// EC200U NETWORK UTC TIME
// =====================================================

// Quectel AT+QLTS=1 returns current GMT/UTC time,
// calculated from the latest network-synchronized time.
// Example:
// +QLTS: "2026/11/27,04:51:00+22,0"

bool getNetworkUtcTime(NetworkTime &t) {

  MODEM_SERIAL.println("AT+QLTS=1");

  String response = waitForToken("OK", 3000);

  int qltsPosition = response.indexOf("+QLTS:");

  if (qltsPosition < 0) {
    return false;
  }

  int firstQuote = response.indexOf('"', qltsPosition);
  int secondQuote = response.indexOf('"', firstQuote + 1);

  if (firstQuote < 0 || secondQuote < 0) {
    return false;
  }

  String timeText = response.substring(firstQuote + 1, secondQuote);

  // Expected date/time portion:
  // YYYY/MM/DD,hh:mm:ss
  if (timeText.length() < 19) {
    return false;
  }

  t.year   = timeText.substring(0, 4).toInt();
  t.month  = timeText.substring(5, 7).toInt();
  t.day    = timeText.substring(8, 10).toInt();
  t.hour   = timeText.substring(11, 13).toInt();
  t.minute = timeText.substring(14, 16).toInt();
  t.second = timeText.substring(17, 19).toInt();

  if (t.year < 2020 ||
      t.month < 1 || t.month > 12 ||
      t.day < 1 || t.day > 31 ||
      t.hour < 0 || t.hour > 23 ||
      t.minute < 0 || t.minute > 59 ||
      t.second < 0 || t.second > 60) {
    return false;
  }

  return true;
}

// Create a unique key for each UTC minute.
uint64_t makeUtcMinuteKey(const NetworkTime &t) {

  uint64_t key = t.year;

  key = key * 100 + t.month;
  key = key * 100 + t.day;
  key = key * 100 + t.hour;
  key = key * 100 + t.minute;

  return key;
}

// Check whether the current UTC minute is an upload boundary.
// 1 minute: every minute.
// 2 minutes: minute 00, 02, 04, 06...
// 30 minutes: minute 00 and 30.
// 60 minutes: minute 00 of every hour.
void checkAutomaticSchedule() {

  unsigned long now = millis();

  if (now - lastClockPollTime < CLOCK_POLL_INTERVAL) {
    return;
  }

  lastClockPollTime = now;

  NetworkTime networkTime;

  if (!getNetworkUtcTime(networkTime)) {

    if (now - lastTimeSyncWarning >= TIME_SYNC_RETRY_INTERVAL) {
      Serial.println(
        "WARNING: EC200U network UTC time is not available. "
        "Automatic schedule is waiting for network time."
      );

      Serial.println("Check modem time with AT+QLTS=1.");

      lastTimeSyncWarning = now;
    }

    return;
  }

  // Only trigger near the start of the aligned minute.
  // Polling is once per second; this gives a small tolerance
  // for modem response and loop timing.
  if (networkTime.second > 5) {
    return;
  }

  if ((networkTime.minute % UPLOAD_INTERVAL_MINUTES) != 0) {
    return;
  }

  uint64_t currentSlotKey = makeUtcMinuteKey(networkTime);

  if (haveHandledScheduledSlot &&
      currentSlotKey == lastScheduledSlotKey) {
    return;
  }

  if (!hasValidReading) {
    Serial.println("Scheduled time reached, but no sensor reading is available yet.");
    return;
  }

  // Mark this minute before starting the blocking HTTP request,
  // preventing duplicate uploads during the same scheduled minute.
  lastScheduledSlotKey = currentSlotKey;
  haveHandledScheduledSlot = true;

  Serial.println("\n==================================");
  Serial.println("AUTOMATIC SCHEDULED UPLOAD");
  Serial.print("UTC time: ");
  Serial.print(networkTime.year);
  Serial.print("-");
  Serial.print(networkTime.month);
  Serial.print("-");
  Serial.print(networkTime.day);
  Serial.print(" ");
  Serial.print(networkTime.hour);
  Serial.print(":");
  Serial.print(networkTime.minute);
  Serial.print(":");
  Serial.println(networkTime.second);

  Serial.print("Schedule interval: ");
  Serial.print(UPLOAD_INTERVAL_MINUTES);
  Serial.println(" minute(s)");

  Serial.print("Latest moisture: ");
  Serial.print(latestMoisture, 2);
  Serial.println(" %");

  String automaticMessage =
    "Automatic scheduled upload every " +
    String(UPLOAD_INTERVAL_MINUTES) +
    " minute(s)";

  if (sendTelemetry(automaticMessage)) {
    Serial.println("Scheduled upload completed.");
  } else {
    Serial.println("Scheduled upload failed. The next scheduled slot will be tried.");
  }
}

// =====================================================
// PUSH BUTTON HANDLING
// =====================================================

void checkButton() {

  bool reading = digitalRead(BUTTON_PIN);

  if (reading != lastButtonReading) {

    lastDebounceTime = millis();
    lastButtonReading = reading;
  }

  if (millis() - lastDebounceTime > DEBOUNCE_TIME) {

    if (reading != stableButtonState) {

      stableButtonState = reading;

      // Button pressed
      if (stableButtonState == LOW) {

        Serial.println("\nMANUAL UPLOAD REQUESTED");

        collectMeasurement();

        sendTelemetry("Manual button upload");
      }
    }
  }
}

// =====================================================
// SMS (RI) HANDLING
// =====================================================

// Interrupt handler: minimal work only. It just raises a flag for the main
// loop. No UART, delays, String operations or measurements are done here.
void riWakeISR() {
  smsWakeRequested = true;
}

// Reads one complete multi-line AT response, from the echoed command through
// its final OK/ERROR line. Used only during sequential SMS processing (never in
// parallel with the HTTP helpers), so it is not a competing UART reader.
String readMultilineResponse(uint32_t timeout) {

  String response = "";
  unsigned long start = millis();

  while (millis() - start < timeout) {

    while (MODEM_SERIAL.available()) {

      char c = MODEM_SERIAL.read();

      Serial.write(c);
      response += c;

      // A standalone OK or ERROR line terminates the response.
      if (response.endsWith("\r\nOK\r\n") ||
          response.endsWith("\r\nERROR\r\n")) {
        return response;
      }

      if (response.indexOf("+CME ERROR:") >= 0 ||
          response.indexOf("+CMS ERROR:") >= 0) {
        return response;
      }

      if (response.length() > 4000) {
        response.remove(0, 2000);
      }
    }
  }

  Serial.println("\nSMS read: timeout waiting for the modem response.");
  return response;
}

// Pulls the message index out of a "+CMGL: <index>,\"REC UNREAD\",..." header.
int parseCmglIndex(const String &header) {

  int colon = header.indexOf(':');
  if (colon < 0) return -1;

  int comma = header.indexOf(',', colon + 1);

  String number = (comma < 0)
    ? header.substring(colon + 1)
    : header.substring(colon + 1, comma);

  number.trim();

  return (number.length() == 0) ? -1 : number.toInt();
}

// Pulls the sender (2nd quoted field) out of a +CMGL header.
String parseCmglSender(const String &header) {

  int quoteCount = 0;
  int start = -1;

  for (unsigned int i = 0; i < header.length(); i++) {

    if (header[i] != '"') continue;

    quoteCount++;

    if (quoteCount == 3) {
      start = i + 1;                          // opening quote of sender field
    }
    else if (quoteCount == 4 && start >= 0) {
      return header.substring(start, i);      // closing quote
    }
  }

  return "";
}

// A sender is accepted only when it exactly matches AUTHORIZED_PHONE_NUMBER.
bool isAuthorizedSender(const String &sender) {

  if (strlen(AUTHORIZED_PHONE_NUMBER) == 0) {
    Serial.println("WARNING: AUTHORIZED_PHONE_NUMBER is not set - SMS rejected.");
    return false;
  }

  return strcmp(sender.c_str(), AUTHORIZED_PHONE_NUMBER) == 0;
}

// Reads every unread SMS, validates it and triggers a fresh reading + upload for
// each accepted "SOILMETER:READ:..." command. Returns true when at least one
// valid command was processed.
bool readAndProcessUnreadSMS() {

  if (!modemReady) {
    Serial.println("SMS read skipped: modem is not ready.");
    return false;
  }

  // Nudge a sleeping modem awake before asking for the inbox.
  sendCommand("AT", "OK", 3000);

  // Capture the WHOLE listing (all messages) before parsing anything.
  MODEM_SERIAL.println("AT+CMGL=\"REC UNREAD\"");

  String response = readMultilineResponse(30000);

  if (response.length() == 0) {
    Serial.println("SMS read: no response from the modem.");
    return false;
  }

  if (response.indexOf("+CMGL:") < 0) {

    if (response.indexOf("ERROR") >= 0) {
      Serial.println("SMS read: modem returned ERROR (is AT+CMGF=1 set?).");
    }
    else {
      Serial.println("SMS read: inbox has no unread messages.");
    }

    return false;
  }

  bool processedAny = false;
  int cursor = 0;

  // Each "+CMGL:" header line is followed by the message body line.
  while (true) {

    int headerPos = response.indexOf("+CMGL:", cursor);
    if (headerPos < 0) break;

    int headerEnd = response.indexOf("\r\n", headerPos);
    if (headerEnd < 0) break;

    String header = response.substring(headerPos, headerEnd);

    int bodyStart = headerEnd + 2;
    int bodyEnd = response.indexOf("\r\n", bodyStart);

    String body = (bodyEnd < 0)
      ? response.substring(bodyStart)
      : response.substring(bodyStart, bodyEnd);

    cursor = (bodyEnd < 0) ? response.length() : bodyEnd + 2;

    int smsIndex = parseCmglIndex(header);
    String sender = parseCmglSender(header);

    sender.trim();
    body.trim();

    Serial.println("SMS sender: " + sender);
    Serial.println("SMS command: " + body);

    if (!isAuthorizedSender(sender)) {
      Serial.println("Rejected: sender is not authorized.");
      continue;
    }

    if (body.indexOf(SMS_COMMAND_PREFIX) != 0) {
      Serial.println("Rejected: not a valid SoilMeter command.");
      continue;
    }

    Serial.println("Valid SoilMeter command.");
    Serial.println("Taking fresh measurement...");

    collectMeasurement();

    if (sendTelemetry("SMS on-demand read request")) {
      Serial.println("SMS-triggered upload completed.");
    }
    else {
      Serial.println("SMS-triggered upload failed.");
    }

    // Remove the processed message so it can never run a second time.
    if (smsIndex >= 0) {
      sendCommand("AT+CMGD=" + String(smsIndex), "OK", 5000);
    }

    processedAny = true;
  }

  return processedAny;
}

// Main-loop entry point for the RI event. Clears the flag, lets the modem wake
// up and then runs one SMS pass. Guarded so two passes never overlap.
void checkSMSWakeEvent() {

  static bool processing = false;

  if (processing || !smsWakeRequested) {
    return;
  }

  // Clear the flag safely; an edge arriving during processing just re-sets it.
  noInterrupts();
  smsWakeRequested = false;
  interrupts();

  processing = true;

  Serial.println("\n========== SMS WAKE EVENT ==========");
  Serial.println("RI falling edge detected on GP2");
  Serial.println("\nReading unread SMS...");

  // Give the modem time to come out of sleep and be responsive.
  delay(SMS_MODEM_WAKE_DELAY_MS);

  if (!readAndProcessUnreadSMS()) {
    Serial.println("No valid SoilMeter SMS to process.");
  }

  Serial.println("===================================");

  processing = false;
}

// =====================================================
// MODEM INITIALIZATION
// =====================================================

// Puts the modem into SMS text mode and asks it to raise the RI line (and
// +CMTI) when a new SMS arrives. AT+QSCLK=2,5 is the tested sleep setting and
// is left exactly as-is.
bool configureSMS() {

  Serial.println("\nConfiguring SMS reception...");

  if (!sendCommand("AT+CMGF=1", "OK", 5000)) {
    Serial.println("SMS config: AT+CMGF=1 failed.");
    return false;
  }
  Serial.println("SMS text mode enabled (AT+CMGF=1).");

  if (!sendCommand("AT+CNMI=2,1,0,0,0", "OK", 5000)) {
    Serial.println("SMS config: AT+CNMI=2,1,0,0,0 failed.");
    return false;
  }
  Serial.println("New-SMS indication enabled (AT+CNMI=2,1,0,0,0).");

  // Tested modem sleep setting - do not change.
  sendCommand("AT+QSCLK=2,5", "OK", 5000);
  Serial.println("Modem sleep configured (AT+QSCLK=2,5).");

  return true;
}

// Wait for the EC200U to finish booting and respond to AT.
// Some modem boards need several seconds after Pico W reset/power-up.
bool waitForModemReady() {

  Serial.println("\nWaiting for EC200U to respond...");

  // Discard stale boot messages before starting AT retries.
  while (MODEM_SERIAL.available()) {
    MODEM_SERIAL.read();
  }

  const int MAX_AT_ATTEMPTS = 15;

  for (int attempt = 1; attempt <= MAX_AT_ATTEMPTS; attempt++) {

    Serial.print("AT communication attempt ");
    Serial.print(attempt);
    Serial.print("/");
    Serial.println(MAX_AT_ATTEMPTS);

    MODEM_SERIAL.println("AT");
    String response = waitForToken("OK", 2000);

    if (response.indexOf("OK") >= 0 &&
        response.indexOf("ERROR") < 0) {
      Serial.println("EC200U AT communication successful.");
      return true;
    }

    // Clear any partial response before the next attempt.
    while (MODEM_SERIAL.available()) {
      MODEM_SERIAL.read();
    }

    delay(1000);
  }

  Serial.println("EC200U did not respond to AT after all retries.");
  Serial.println("Check modem power, common GND, TX/RX wiring and UART baud rate.");
  return false;
}

bool initializeModem() {

  Serial.println("\nInitializing EC200U...");

  // Retry AT instead of failing on the first timeout.
  if (!waitForModemReady()) return false;

  // Reuse existing Airtel PDP connection
  if (!sendCommand("AT+QIACT?", "OK")) return false;

  // Ask the modem to accept automatic network time-zone updates.
  // If this command is unsupported by a particular firmware revision,
  // continue initialization and let AT+QLTS=1 determine availability.
  Serial.println("\nEnabling network time updates...");
  sendCommand("AT+CTZU=1", "OK", 3000);

  // Check whether network-synchronized UTC time is available.
  NetworkTime initialTime;
  if (getNetworkUtcTime(initialTime)) {
    Serial.println("EC200U network UTC time is available.");
  } else {
    Serial.println("Network UTC time is not synchronized yet.");
    Serial.println("Automatic uploads will wait until AT+QLTS=1 returns valid time.");
  }

  // SSL configuration
  if (!sendCommand(
    "AT+QSSLCFG=\"sslversion\",1,4", "OK")) return false;

  if (!sendCommand(
    "AT+QSSLCFG=\"ciphersuite\",1,0xFFFF", "OK")) return false;

  // TEST SETTING:
  // Certificate verification is disabled.
  if (!sendCommand(
    "AT+QSSLCFG=\"seclevel\",1,0", "OK")) return false;

  if (!sendCommand(
    "AT+QSSLCFG=\"sni\",1,1", "OK")) return false;

  // HTTP configuration
  if (!sendCommand(
    "AT+QHTTPCFG=\"contextid\",1", "OK")) return false;

  if (!sendCommand(
    "AT+QHTTPCFG=\"sslctxid\",1", "OK")) return false;

  if (!sendCommand(
    "AT+QHTTPCFG=\"contenttype\",4", "OK")) return false;

  // Adds the "x-api-key" header when an API key is configured.
  configureRequestHeaders();

  // SMS reception: text mode + new-message indication over RI. A failure here
  // is not fatal for HTTP telemetry, so we warn and continue.
  if (!configureSMS()) {
    Serial.println("WARNING: SMS configuration did not fully succeed.");
  }

  Serial.println("\nEC200U INITIALIZATION SUCCESSFUL");

  return true;
}

// =====================================================
// SETUP
// =====================================================

void setup() {

  Serial.begin(115200);

  delay(2000);

  MODEM_SERIAL.setTX(0);
  MODEM_SERIAL.setRX(1);

  MODEM_SERIAL.begin(115200);

  // Allow the modem time to complete its own startup.
  delay(5000);

  initializeSensor();

  // EC200U MAIN_RI -> GP2. Active LOW: the modem pulses this line when an SMS
  // arrives. An external pull-up is expected on the line.
  pinMode(RI_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(RI_PIN), riWakeISR, FALLING);

  Serial.println("\n==================================");
  Serial.println("       SOILMETER M1 SYSTEM");
  Serial.println("==================================");

  modemReady = initializeModem();

  if (!modemReady) {

    Serial.println("\nMODEM INITIALIZATION FAILED.");

    Serial.println("Check EC200U connection and restart.");

    return;
  }

  lastSampleTime      = millis();
  lastClockPollTime   = millis();
  lastRequestPollTime = millis();

  Serial.println("\nSOILMETER M1 READY");

  Serial.print("Serial number: ");
  Serial.println(SERIAL_NO);

  Serial.println("Sensor reading: Every 10 seconds");

  Serial.print("Automatic upload: Every ");
  Serial.print(UPLOAD_INTERVAL_MINUTES);
  Serial.println(" minute(s), aligned to UTC clock boundaries");

  Serial.print("Read-now poll: Every ");
  Serial.print(READ_REQUEST_POLL_INTERVAL / 1000UL);
  Serial.println(" second(s) from the dashboard");

  Serial.println("Manual upload: Press GP14 button");

  Serial.println("SMS trigger: EC200U RI on GP2 (active LOW)");
}

// =====================================================
// MAIN LOOP
// =====================================================

void loop() {

  if (!modemReady) {
    delay(1000);
    return;
  }

  unsigned long currentTime = millis();

  // ---------------------------------------------------
  // SENSOR MEASUREMENT EVERY 10 SECONDS
  // ---------------------------------------------------

  if (currentTime - lastSampleTime >= SAMPLE_INTERVAL) {

    // Advance by the interval instead of resetting from the
    // current time, reducing drift during normal operation.
    lastSampleTime += SAMPLE_INTERVAL;

    collectMeasurement();
  }

  // ---------------------------------------------------
  // MANUAL BUTTON UPLOAD
  // ---------------------------------------------------

  checkButton();

  // ---------------------------------------------------
  // SMS WAKE: EC200U RI (GP2 falling edge) -> read SMS
  // ---------------------------------------------------

  checkSMSWakeEvent();

  // ---------------------------------------------------
  // STAGE 1 SMS SLEEP TEST: background modem traffic is disabled.
  // checkAutomaticSchedule() polls AT+QLTS=1 every second, which
  // keeps the modem awake. Re-enable both calls after the SMS
  // sleep test. The functions themselves are kept, unchanged.
  // ---------------------------------------------------

  // checkReadRequests();
  // checkAutomaticSchedule();
}
