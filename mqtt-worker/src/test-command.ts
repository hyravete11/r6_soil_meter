/**
 * Manual MQTT command publishing test.
 *
 * Purpose:
 *   Publishes a single `READ_NOW` command to a device's command topic so the
 *   command path can be verified by hand (e.g. with `mosquitto_sub`), before the
 *   worker is wired to publish automatically.
 *
 * This is a standalone script: it creates its own short-lived MQTT client and
 * does not touch the main worker's client or behaviour.
 *
 * Run with: npm run test:command
 */

// Loads variables from a local `.env` file (see .env.example), if present.
import "dotenv/config";
import { connect } from "mqtt";

/** Broker URL, with a local development fallback. */
const MQTT_URL = process.env.MQTT_URL ?? "mqtt://127.0.0.1:1883";

/** Unique client ID so this test never clashes with the running worker. */
const CLIENT_ID = "soil-meter-command-test";

/** Target device and request used for the manual test. */
const SERIAL_NO = "R6L-SMS1-0001";
const REQUEST_ID = 123;

const TOPIC = `soilmeter/${SERIAL_NO}/command`;
const PAYLOAD = JSON.stringify({ command: "READ_NOW", requestId: REQUEST_ID });

const log = (message: string): void => console.log(`[command-test] ${message}`);

function main(): void {
  log(`connecting to broker at ${MQTT_URL} ...`);

  const client = connect(MQTT_URL, { clientId: CLIENT_ID });

  client.on("error", (error) => {
    log(`connection error: ${error.message}`);
  });

  client.on("connect", () => {
    log(`connected (client ID: ${CLIENT_ID})`);

    // QoS 1 / retain false, matching the worker's command settings.
    client.publish(TOPIC, PAYLOAD, { qos: 1, retain: false }, (error) => {
      if (error) {
        log(`ERROR - failed to publish to "${TOPIC}": ${error.message}`);
        client.end(true, {}, () => process.exit(1));
        return;
      }

      log(`SUCCESS - published to "${TOPIC}"`);
      log(`payload: ${PAYLOAD}`);

      // Disconnect cleanly once the message is on the wire.
      client.end(false, {}, () => {
        log("disconnected.");
        process.exit(0);
      });
    });
  });
}

main();
