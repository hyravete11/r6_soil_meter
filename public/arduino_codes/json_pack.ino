/*
 * Soil Meter - Raspberry Pi Pico W + Quectel EC200U (LTE Cat 1)
 * Pushes one reading to https://soil-meter.netlify.app/api/telemetry
 *
 * Arduino IDE:  Board = "Raspberry Pi Pico W" (Raspberry Pi Pico/RP2040 core)
 * No extra libraries - raw AT commands.
 *
 * Wiring (EC200U UART is 1.8 V -> use a level shifter):
 *   EC200U TXD -> GP5 (Serial2 RX)     EC200U RXD -> GP4 (Serial2 TX)
 *   GND <-> GND                        VCC -> 3.8-4.2V, >=2A (NOT the Pico 5V pin)
 *   Soil sensor AO -> GP26 (ADC0)      Battery divider -> GP27 (ADC1)
 */

 

#define DEVICE_SERIAL   "R6L-SMS1-0001"      // must already be registered in the DB
#define APN             "internet"           // your SIM APN
#define HOST            "soil-meter.netlify.app"
#define PATH            "/api/telemetry"
#define PUSH_EVERY_MS   60000UL

// ---- calibrate to your own sensor / divider ----
const int   SOIL_ADC_DRY   = 3300;   // raw ADC in dry air
const int   SOIL_ADC_WET   = 1300;   // raw ADC in water
const float BATT_EMPTY_V   = 3.3f;   // battery volts at 0%
const float BATT_FULL_V    = 4.2f;   // battery volts at 100%
const float BATT_DIVIDER   = 2.0f;   // your resistor divider ratio

unsigned long lastPush = 0;

/* ---------------- modem helpers ---------------- */

void modemCmd(const char* cmd, unsigned long waitMs = 1500) {
  while (Serial2.available()) Serial2.read();
  Serial2.println(cmd);
  unsigned long t = millis();
  while (millis() - t < waitMs)
    while (Serial2.available()) Serial.write(Serial2.read());
  Serial.println();
}

bool modemWait(const char* token, unsigned long timeoutMs, String* out = nullptr) {
  String buf;
  unsigned long t = millis();
  while (millis() - t < timeoutMs) {
    while (Serial2.available()) {
      char c = Serial2.read();
      Serial.write(c);
      buf += c;
      if (out) *out += c;
      if (buf.indexOf(token) >= 0) return true;
    }
  }
  return false;
}

/* ---------------- sensors ---------------- */

float readMoisture() {
  int raw = analogRead(26);                                   // RP2040 ADC: 0..4095
  float pct = (float)(SOIL_ADC_DRY - raw) * 100.0f / (float)(SOIL_ADC_DRY - SOIL_ADC_WET);
  return constrain(pct, 0.0f, 100.0f);
}

float readBattery() {
  int raw = analogRead(27);
  float volts = raw * 3.3f / 4095.0f * BATT_DIVIDER;          // back to real battery volts
  float pct = (volts - BATT_EMPTY_V) * 100.0f / (BATT_FULL_V - BATT_EMPTY_V);
  return constrain(pct, 0.0f, 100.0f);
}

/* ---------------- push one reading ---------------- */

void pushReading() {
  float moisture = readMoisture();
  float battery  = readBattery();

  char body[170];
  snprintf(body, sizeof(body),
           "{\"serialNo\":\"%s\",\"moisture\":%.1f,\"battery\":%.0f,\"message\":\"Sensor OK\"}",
           DEVICE_SERIAL, moisture, battery);

  char url[170], cmd[40];
  snprintf(url, sizeof(url), "https://%s%s", HOST, PATH);

  Serial.println(F("-- pushing reading --"));

  modemCmd("AT+QHTTPCFG=\"contextid\",1");
  modemCmd("AT+QHTTPCFG=\"sslctxid\",1");
  modemCmd("AT+QSSLCFG=\"sslversion\",1,4");    // TLS 1.2 = 3, TLS 1.3 = 4 (check AT+QSSLCFG=?)
  modemCmd("AT+QSSLCFG=\"seclevel\",1,0");      // 0 = skip cert check (simplest)
  modemCmd("AT+QSSLCFG=\"sni\",1,1");
  modemCmd("AT+QHTTPCFG=\"requestheader\",1");
  modemCmd("AT+QHTTPCFG=\"header\",\"Content-Type: application/json\"");

  // 1) give the URL
  snprintf(cmd, sizeof(cmd), "AT+QHTTPURL=%d,60", (int)strlen(url));
  Serial2.println(cmd);
  if (!modemWait("CONNECT", 5000)) { Serial.println(F("URL: no CONNECT")); return; }
  Serial2.print(url);
  modemWait("OK", 10000);

  // 2) POST the JSON body
  snprintf(cmd, sizeof(cmd), "AT+QHTTPPOST=%d,60,60", (int)strlen(body));
  Serial2.println(cmd);
  if (!modemWait("CONNECT", 5000)) { Serial.println(F("POST: no CONNECT")); return; }
  Serial2.print(body);
  modemWait("OK", 15000);

  // 3) read the reply -> you want "201" and the inserted "id"
  String resp;
  Serial2.println(F("AT+QHTTPREAD=60"));
  modemWait("OK", 20000, &resp);
  Serial.println(resp.indexOf("\"id\"") >= 0 ? F("OK: reading stored")
                                             : F("Check response above"));
}

/* ---------------- setup / loop ---------------- */

void setup() {
  Serial.begin(115200);       // USB serial (debug)
  Serial2.begin(115200);      // hardware UART1 on GP4/GP5 -> EC200U
  analogReadResolution(12);
  delay(3000);                // let the modem boot

  Serial.println(F("Soil meter starting..."));
  modemCmd("AT");
  modemCmd("AT+CPIN?", 3000);                                   // SIM ready?
  modemCmd("AT+QICSGP=1,1,\"" APN "\",\"\",\"\",1", 3000);      // set APN
  modemCmd("AT+QIACT=1", 8000);                                 // open data connection
  modemCmd("AT+QIACT?", 5000);                                  // should show an IP

  pushReading();
  lastPush = millis();
}

void loop() {
  if (millis() - lastPush >= PUSH_EVERY_MS) {
    pushReading();
    lastPush = millis();
  }
}