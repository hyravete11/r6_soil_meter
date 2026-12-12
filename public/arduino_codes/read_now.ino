#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>

const char* WIFI_SSID = "your-ssid";
const char* WIFI_PASSWORD = "your-password";
const char* BASE_URL  = "https://soil-meter.netlify.app";
const char* API_KEY   = "";                    // same value as TELEMETRY_API_KEY, or ""
const char* SERIAL_NO = "R6L-SMS1-0001";
const unsigned long POLL_INTERVAL_MS = 15000;

// True when the dashboard has queued a "read now" request.
bool readRequested() {
  WiFiClientSecure client;
  client.setInsecure();                        // pin a root CA for production

  HTTPClient http;
  http.begin(client, String(BASE_URL) + "/api/telemetry/request?serialNo=" + SERIAL_NO);
  if (*API_KEY) http.addHeader("x-api-key", API_KEY);

  int status = http.GET();
  bool wanted = (status == 200) && http.getString().indexOf("\"request\":{") >= 0;
  http.end();
  return wanted;
}

// Pushing a reading also fulfils the request on the server.
bool pushReading(float moisture, float battery, const char* message) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.begin(client, String(BASE_URL) + "/api/telemetry");
  http.addHeader("Content-Type", "application/json");
  if (*API_KEY) http.addHeader("x-api-key", API_KEY);

  String body = String("{\"serialNo\":\"") + SERIAL_NO +
                "\",\"moisture\":" + String(moisture, 1) +
                ",\"battery\":" + String(battery, 0) +
                ",\"message\":\"" + message + "\"}";

  int status = http.POST(body);
  http.end();
  return status == 201;
}

void setup() {
  Serial.begin(115200);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) delay(500);
}

void loop() {
  static unsigned long lastPoll = 0;
  if (millis() - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = millis();
    if (readRequested()) {
      pushReading(readMoisturePercent(), readBatteryPercent(), "on-demand read");
    }
  }
  // Keep your normal scheduled upload separate, e.g. every 30 minutes.
}