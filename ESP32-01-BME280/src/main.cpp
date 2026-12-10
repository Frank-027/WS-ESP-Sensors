#include <Arduino.h>
#include <WiFi.h>
#include <Wire.h>
#include <Adafruit_BME280.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>

// ==========================================
// WiFi instellingen
// ==========================================

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// WebSocket instellingen
const char* ws_host = "YOUR_SERVER_ADDRESS"; // For example: "192.168.0.36"
const uint16_t ws_port = 8000;
const char* ws_path = "/sensors";

// Identificatie ESP32
#define DEVICE_ID "ESP32-01"
#define SENSOR_TYPE "BME280"

// I2C pinnen
#define SDA_PIN 21
#define SCL_PIN 22

// ==========================================
// Objecten
// ==========================================

Adafruit_BME280 bme;
WebSocketsClient webSocket;

// ==========================================
// Dynamische configuratie
// ==========================================

unsigned long meetInterval = 2000;

bool dataEnabled = true;

bool sendTemperature = true;
bool sendHumidity = true;
bool sendPressure = true;

// ==========================================
// Statusvariabelen
// ==========================================

unsigned long vorigeMeting = 0;

bool wsConnected = false;

bool reconnectRequested = false;
bool restartRequested = false;

bool reconnectWaiting = false;
unsigned long disconnectTime = 0;

unsigned long restartTime = 0;


// ==========================================
// JSON bericht verzenden
// ==========================================

void sendJson(JsonDocument& doc) {

    String bericht;

    serializeJson(doc, bericht);

    Serial.println(bericht);

    if (wsConnected) {
        webSocket.sendTXT(bericht);
    }
}


// ==========================================
// Actuele configuratie toevoegen aan JSON
// ==========================================

void addConfiguration(JsonDocument& doc) {

    doc["enabled"] = dataEnabled;
    doc["interval"] = meetInterval;

    JsonObject fields = doc["fields"].to<JsonObject>();

    fields["temperature"] = sendTemperature;
    fields["humidity"] = sendHumidity;
    fields["pressure"] = sendPressure;
}


// ==========================================
// ESP32 registreren bij de server
// ==========================================

void registerDevice() {

    JsonDocument doc;

    doc["type"] = "register";
    doc["device"] = DEVICE_ID;
    doc["sensor"] = SENSOR_TYPE;

    JsonArray capabilities =
        doc["capabilities"].to<JsonArray>();

    capabilities.add("temperature");
    capabilities.add("humidity");
    capabilities.add("pressure");

    addConfiguration(doc);

    sendJson(doc);
}


// ==========================================
// Acknowledgement verzenden
// ==========================================

void sendAck(const char* action,
             bool success,
             const char* message) {

    JsonDocument doc;

    doc["type"] = "ack";
    doc["device"] = DEVICE_ID;
    doc["action"] = action;
    doc["success"] = success;
    doc["message"] = message;

    addConfiguration(doc);

    sendJson(doc);
}


// ==========================================
// Ontvangen commando verwerken
// ==========================================

void processCommand(uint8_t* payload,
                    size_t length) {

    JsonDocument doc;

    DeserializationError error =
        deserializeJson(doc, payload, length);

    if (error) {

        Serial.println("Ongeldig JSON-bericht");
        return;

    }

    const char* type = doc["type"] | "";
    const char* device = doc["device"] | "";
    const char* action = doc["action"] | "";

    // Enkel commando's verwerken
    if (strcmp(type, "command") != 0) {
        return;
    }

    // Controleren of het commando voor ons is
    if (strcmp(device, DEVICE_ID) != 0) {
        return;
    }

    Serial.print("Commando ontvangen: ");
    Serial.println(action);


    // --------------------------------------
    // CONFIGURE
    // --------------------------------------

    if (strcmp(action, "configure") == 0) {

        // Eerst tijdelijke variabelen gebruiken
        unsigned long nieuwInterval = meetInterval;

        bool nieuwTemperature = sendTemperature;
        bool nieuwHumidity = sendHumidity;
        bool nieuwPressure = sendPressure;

        // Meetinterval controleren
        if (doc["interval"].is<JsonVariant>()) {

            if (!doc["interval"].is<unsigned long>()) {

                sendAck(action, false,
                        "Ongeldig meetinterval");

                return;
            }

            nieuwInterval =
                doc["interval"].as<unsigned long>();

            if (nieuwInterval < 500 ||
                nieuwInterval > 60000) {

                sendAck(action, false,
                        "Interval moet tussen 500 en 60000 ms liggen");

                return;
            }
        }

        // Geselecteerde meetwaarden verwerken
        if (doc["fields"].is<JsonObject>()) {

            if (!doc["fields"].is<JsonObject>()) {

                sendAck(action, false,
                        "Ongeldige fields");

                return;
            }

            JsonObject fields =
                doc["fields"].as<JsonObject>();

            if (fields["temperature"].is<JsonVariant>()) {

                if (!fields["temperature"].is<bool>()) {
                    sendAck(action, false,
                            "Ongeldige temperature instelling");
                    return;
                }

                nieuwTemperature =
                    fields["temperature"].as<bool>();
            }

            if (fields["humidity"].is<JsonVariant>()) {

                if (!fields["humidity"].is<bool>()) {
                    sendAck(action, false,
                            "Ongeldige humidity instelling");
                    return;
                }

                nieuwHumidity =
                    fields["humidity"].as<bool>();
            }

            if (fields["pressure"].is<JsonVariant>()) {

                if (!fields["pressure"].is<bool>()) {
                    sendAck(action, false,
                            "Ongeldige pressure instelling");
                    return;
                }

                nieuwPressure =
                    fields["pressure"].as<bool>();
            }
        }

        // Minstens één meetwaarde selecteren
        if (!nieuwTemperature &&
            !nieuwHumidity &&
            !nieuwPressure) {

            sendAck(action, false,
                    "Selecteer minstens een meetwaarde");

            return;
        }

        // Nieuwe configuratie toepassen
        meetInterval = nieuwInterval;

        sendTemperature = nieuwTemperature;
        sendHumidity = nieuwHumidity;
        sendPressure = nieuwPressure;

        sendAck(action, true,
                "Configuratie aangepast");
    }


    // --------------------------------------
    // PAUSE
    // --------------------------------------

    else if (strcmp(action, "pause") == 0) {

        dataEnabled = false;

        sendAck(action, true,
                "Datastroom gepauzeerd");
    }


    // --------------------------------------
    // RESUME
    // --------------------------------------

    else if (strcmp(action, "resume") == 0) {

        dataEnabled = true;

        sendAck(action, true,
                "Datastroom geactiveerd");
    }


    // --------------------------------------
    // RECONNECT
    // --------------------------------------

    else if (strcmp(action, "reconnect") == 0) {

        sendAck(action, true,
                "WebSocket wordt opnieuw verbonden");

        reconnectRequested = true;
    }


    // --------------------------------------
    // RESTART
    // --------------------------------------

    else if (strcmp(action, "restart") == 0) {

        sendAck(action, true,
                "ESP32 wordt herstart");

        restartRequested = true;
        restartTime = millis();
    }


    // --------------------------------------
    // ONBEKEND COMMANDO
    // --------------------------------------

    else {

        sendAck(action, false,
                "Onbekend commando");
    }
}


// ==========================================
// WebSocket events
// ==========================================

void webSocketEvent(WStype_t type,
                    uint8_t* payload,
                    size_t length) {

    switch (type) {

        case WStype_CONNECTED:

            Serial.println("WebSocket verbonden");

            wsConnected = true;

            // Registreren bij iedere verbinding
            registerDevice();

            break;


        case WStype_DISCONNECTED:

            Serial.println("WebSocket niet verbonden");

            wsConnected = false;

            break;


        case WStype_TEXT:

            Serial.print("Ontvangen: ");
            Serial.write(payload, length);
            Serial.println();

            processCommand(payload, length);

            break;


        default:
            break;
    }
}


// ==========================================
// Meetwaarden verzenden
// ==========================================

void sendMeasurements() {

    JsonDocument doc;

    doc["type"] = "measurement";
    doc["device"] = DEVICE_ID;
    doc["sensor"] = SENSOR_TYPE;

    // Temperatuur
    if (sendTemperature) {

        doc["temperature"] =
            bme.readTemperature();
    }

    // Luchtvochtigheid
    if (sendHumidity) {

        doc["humidity"] =
            bme.readHumidity();
    }

    // Luchtdruk
    if (sendPressure) {

        doc["pressure"] =
            bme.readPressure() / 100.0;
    }

    sendJson(doc);
}


// ==========================================
// Setup
// ==========================================

void setup() {

    Serial.begin(115200);

    // I2C initialiseren
    Wire.begin(SDA_PIN, SCL_PIN);

    // BME280 initialiseren
    if (!bme.begin(0x76)) {

        if (!bme.begin(0x77)) {

            Serial.println("BME280 niet gevonden!");

            while (true) {
                delay(1000);
            }
        }
    }

    Serial.println("BME280 gevonden");

    // Verbinden met WiFi
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid, password);

    Serial.print("Verbinden met WiFi");

    while (WiFi.status() != WL_CONNECTED) {

        delay(500);
        Serial.print(".");
    }

    Serial.println();
    Serial.println("WiFi verbonden");
    Serial.println(WiFi.localIP());

    // WebSocket initialiseren
    webSocket.begin(ws_host, ws_port, ws_path);
    webSocket.onEvent(webSocketEvent);

    // Automatisch opnieuw verbinden na 5 sec.
    webSocket.setReconnectInterval(5000);
}


// ==========================================
// Loop
// ==========================================

void loop() {

    // Tijdelijk wachten bij een reconnect
    if (reconnectWaiting) {

        if (millis() - disconnectTime < 5000) {
            return;
        }

        reconnectWaiting = false;
    }

    // WebSocket actief houden
    webSocket.loop();

    // Volledige ESP32 herstarten
    if (restartRequested) {

        if (millis() - restartTime >= 250) {

            Serial.println("ESP32 herstarten");

            ESP.restart();
        }

        return;
    }

    // WebSocket verbinding herstarten
    if (reconnectRequested) {

        reconnectRequested = false;

        Serial.println("WebSocket herverbinden");

        webSocket.disconnect();

        wsConnected = false;

        disconnectTime = millis();
        reconnectWaiting = true;

        return;
    }

    // Meetwaarden ophalen en verzenden
    if (dataEnabled &&
        millis() - vorigeMeting >= meetInterval) {

        vorigeMeting = millis();

        sendMeasurements();
    }
}