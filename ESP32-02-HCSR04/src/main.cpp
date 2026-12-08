#include <Arduino.h>
#include <WiFi.h>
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
#define DEVICE_ID "ESP32-02"
#define SENSOR_TYPE "HC-SR04"

// HC-SR04 pinnen
#define TRIG_PIN 5
#define ECHO_PIN 18

// Geluidssnelheid in cm/microseconde
#define GELUID_SNELHEID 0.0343

// ==========================================
// Objecten
// ==========================================

WebSocketsClient webSocket;

// ==========================================
// Dynamische configuratie
// ==========================================

unsigned long meetInterval = 500;

bool dataEnabled = true;
bool sendDistance = true;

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

    fields["distance"] = sendDistance;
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

    capabilities.add("distance");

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

    unsigned long nieuwInterval = meetInterval;
    bool nieuwDistance = sendDistance;

    // Meetinterval controleren
    if (doc["interval"].is<JsonVariant>()) {

        if (!doc["interval"].is<unsigned long>()) {

            sendAck(action, false,
                    "Ongeldig meetinterval");

            return;
        }

        nieuwInterval =
            doc["interval"].as<unsigned long>();

        if (nieuwInterval < 100 ||
            nieuwInterval > 60000) {

            sendAck(action, false,
                    "Interval moet tussen 100 en 60000 ms liggen");

            return;
        }
    }

    // Geselecteerde meetwaarden verwerken
    if (doc["fields"].is<JsonVariant>()) {

        if (!doc["fields"].is<JsonObject>()) {

            sendAck(action, false,
                    "Ongeldige fields");

            return;
        }

        JsonObject fields =
            doc["fields"].as<JsonObject>();

        if (fields["distance"].is<JsonVariant>()) {

            if (!fields["distance"].is<bool>()) {

                sendAck(action, false,
                        "Ongeldige distance instelling");

                return;
            }

            nieuwDistance =
                fields["distance"].as<bool>();
        }
    }

    // Minstens een meetwaarde selecteren
    if (!nieuwDistance) {

        sendAck(action, false,
                "Selecteer minstens een meetwaarde of gebruik pause");

        return;
    }

    // Nieuwe configuratie toepassen
    meetInterval = nieuwInterval;
    sendDistance = nieuwDistance;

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
// Afstand meten
// ==========================================

float meetAfstand() {

    digitalWrite(TRIG_PIN, LOW);
    delayMicroseconds(2);

    digitalWrite(TRIG_PIN, HIGH);
    delayMicroseconds(10);

    digitalWrite(TRIG_PIN, LOW);

    unsigned long duur = pulseIn(
        ECHO_PIN, HIGH, 30000
    );

    // Geen echo ontvangen
    if (duur == 0) {
        return -1.0;
    }

    float afstand = duur * GELUID_SNELHEID / 2.0;

    return afstand;
}


// ==========================================
// Meetwaarden verzenden
// ==========================================

void sendMeasurements() {

    JsonDocument doc;

    doc["type"] = "measurement";
    doc["device"] = DEVICE_ID;
    doc["sensor"] = SENSOR_TYPE;

    if (sendDistance) {

        float afstand = meetAfstand();

        if (afstand < 0) {

            doc["distance"] = nullptr;

        } else {

            doc["distance"] = afstand;

        }
    }

    sendJson(doc);
}


// ==========================================
// Setup
// ==========================================

void setup() {

    Serial.begin(115200);

    pinMode(TRIG_PIN, OUTPUT);
    pinMode(ECHO_PIN, INPUT);

    digitalWrite(TRIG_PIN, LOW);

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