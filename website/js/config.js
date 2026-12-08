// ==========================================
// WebSocket instellingen
// ==========================================

const WS_URL =
    `ws://${window.location.hostname}:8000/config`;

let socket;
let devices = [];

// HTML-kaarten per device bijhouden
const deviceCards = new Map();

let messageTimer;


// ==========================================
// Nederlandse namen van meetwaarden
// ==========================================

const fieldLabels = {
    temperature: "Temperatuur (°C)",
    humidity: "Luchtvochtigheid (%)",
    pressure: "Luchtdruk (hPa)",
    distance: "Afstand (cm)"
};


// ==========================================
// Verbindingsstatus
// ==========================================

function updateConnectionStatus(connected) {

    const status = document.getElementById(
        "connection-status"
    );

    status.textContent = connected
        ? "WebSocket verbonden"
        : "Niet verbonden";

    status.className = connected
        ? "online"
        : "offline";

    renderDevices();
}


// ==========================================
// Meldingen tonen
// ==========================================

function showMessage(message, type = "info") {

    const box = document.getElementById(
        "message-box"
    );

    box.textContent = message;
    box.className = `message-${type}`;
    box.hidden = false;

    clearTimeout(messageTimer);

    messageTimer = setTimeout(() => {
        box.hidden = true;
    }, 5000);
}


// ==========================================
// Datum en tijd formatteren
// ==========================================

function formatTime(value) {

    if (!value) {
        return "--";
    }

    return new Date(value).toLocaleString("nl-BE");
}


// ==========================================
// Commando naar ESP32 sturen
// ==========================================

function sendCommand(deviceId, action, parameters = {}) {

    if (!socket ||
        socket.readyState !== WebSocket.OPEN) {

        showMessage(
            "Geen verbinding met de server",
            "error"
        );

        return false;
    }

    const command = {
        type: "command",
        device: deviceId,
        action: action,
        ...parameters
    };

    socket.send(JSON.stringify(command));

    console.log("Commando verzonden:", command);

    return true;
}


// ==========================================
// Minimale meetinterval bepalen
// ==========================================

function minimumInterval(device) {

    if (device.sensor === "HC-SR04") {
        return 100;
    }

    return 500;
}


// ==========================================
// Nieuwe device-kaart aanmaken
// ==========================================

function createDeviceCard(device) {

    const card = document.createElement("article");

    card.className = "device-card";

    // Enkel vaste HTML-code gebruiken.
    // Device-informatie wordt later ingevuld.

    card.innerHTML = `

        <div class="device-header">

            <div>
                <h2 class="device-name"></h2>
                <p class="sensor-name"></p>
            </div>

            <span class="device-status"></span>

        </div>

        <div class="device-info">

            <div class="info-item">
                <span>IP-adres</span>
                <strong class="device-ip">--</strong>
            </div>

            <div class="info-item">
                <span>Ontvangen berichten</span>
                <strong class="message-count">0</strong>
            </div>

            <div class="info-item">
                <span>Verbonden sinds</span>
                <strong class="connected-since">--</strong>
            </div>

            <div class="info-item">
                <span>Laatste meting</span>
                <strong class="last-measurement">--</strong>
            </div>

            <div class="info-item">
                <span>Actueel meetinterval</span>
                <strong class="current-interval">--</strong>
            </div>

            <div class="info-item">
                <span>WebSocket</span>
                <strong class="websocket-status">--</strong>
            </div>

        </div>

        <div class="configuration">

            <h3>Te versturen meetwaarden</h3>

            <div class="field-list"></div>

            <label class="interval-label">
                Meetinterval (ms)

                <input type="number"
                       class="interval-input"
                       step="1"
                       max="60000">
            </label>

            <p class="dirty-notice" hidden>
                Niet-opgeslagen wijzigingen
            </p>

            <button class="btn-save">
                Configuratie toepassen
            </button>

        </div>

        <div class="button-group">

            <button class="btn-pause">
                Pauzeren
            </button>

            <button class="btn-reconnect">
                Herverbinden
            </button>

            <button class="btn-restart">
                ESP32 herstarten
            </button>

        </div>

    `;

    const entry = {
        card: card,
        device: device,
        dirty: false,
        pending: false,
        capabilitiesKey: null,
        fieldInputs: new Map()
    };

    // HTML-elementen bewaren

    entry.intervalInput =
        card.querySelector(".interval-input");

    entry.fieldList =
        card.querySelector(".field-list");

    entry.saveButton =
        card.querySelector(".btn-save");

    entry.pauseButton =
        card.querySelector(".btn-pause");

    entry.reconnectButton =
        card.querySelector(".btn-reconnect");

    entry.restartButton =
        card.querySelector(".btn-restart");

    entry.dirtyNotice =
        card.querySelector(".dirty-notice");


    // --------------------------------------
    // Meetinterval gewijzigd
    // --------------------------------------

    entry.intervalInput.addEventListener(
        "input",
        () => markDirty(entry)
    );


    // --------------------------------------
    // Configuratie toepassen
    // --------------------------------------

    entry.saveButton.addEventListener(
        "click",
        () => applyConfiguration(entry)
    );


    // --------------------------------------
    // Pauzeren / Hervatten
    // --------------------------------------

    entry.pauseButton.addEventListener(
        "click",
        () => {

            const action = entry.device.enabled
                ? "pause"
                : "resume";

            sendCommand(
                entry.device.device,
                action
            );
        }
    );


    // --------------------------------------
    // WebSocket herverbinden
    // --------------------------------------

    entry.reconnectButton.addEventListener(
        "click",
        () => {

            sendCommand(
                entry.device.device,
                "reconnect"
            );
        }
    );


    // --------------------------------------
    // ESP32 volledig herstarten
    // --------------------------------------

    entry.restartButton.addEventListener(
        "click",
        () => {

            const confirmed = confirm(
                `${entry.device.device} herstarten?`
            );

            if (confirmed) {

                sendCommand(
                    entry.device.device,
                    "restart"
                );
            }
        }
    );


    document.getElementById("device-list")
        .appendChild(card);

    deviceCards.set(device.device, entry);

    return entry;
}


// ==========================================
// Niet-opgeslagen wijzigingen markeren
// ==========================================

function markDirty(entry) {

    entry.dirty = true;
    entry.dirtyNotice.hidden = false;
}


// ==========================================
// Selectievakjes dynamisch aanmaken
// ==========================================

function createFieldInputs(entry) {

    const capabilities =
        entry.device.capabilities || [];

    const key = JSON.stringify(capabilities);

    // Enkel opnieuw aanmaken indien gewijzigd
    if (entry.capabilitiesKey === key) {
        return;
    }

    entry.capabilitiesKey = key;

    entry.fieldList.replaceChildren();
    entry.fieldInputs.clear();

    capabilities.forEach(field => {

        const label = document.createElement("label");

        label.className = "field-option";

        const checkbox = document.createElement("input");

        checkbox.type = "checkbox";

        const text = document.createElement("span");

        text.textContent =
            fieldLabels[field] || field;

        label.append(checkbox, text);

        entry.fieldList.appendChild(label);

        entry.fieldInputs.set(field, checkbox);

        checkbox.addEventListener(
            "change",
            () => markDirty(entry)
        );
    });

    // Nieuwe mogelijkheden ontvangen
    entry.dirty = false;
    entry.dirtyNotice.hidden = true;
}


// ==========================================
// Configuratie toepassen
// ==========================================

function applyConfiguration(entry) {

    const device = entry.device;

    const interval = Number(
        entry.intervalInput.value
    );

    const minimum = minimumInterval(device);

    if (!Number.isInteger(interval) ||
        interval < minimum ||
        interval > 60000) {

        showMessage(
            `Meetinterval moet tussen ${minimum}` +
            ` en 60000 ms liggen`,
            "error"
        );

        return;
    }

    const fields = {};

    entry.fieldInputs.forEach((input, field) => {

        fields[field] = input.checked;

    });

    // Minstens één meetwaarde selecteren

    if (!Object.values(fields).some(Boolean)) {

        showMessage(
            "Selecteer minstens één meetwaarde " +
            "of gebruik Pauzeren",
            "error"
        );

        return;
    }

    const sent = sendCommand(
        device.device,
        "configure",
        {
            interval: interval,
            fields: fields
        }
    );

    if (sent) {

        entry.pending = true;

        updateDeviceCard(entry, device);

        // Timeout indien geen ACK ontvangen wordt

        clearTimeout(entry.ackTimer);

        entry.ackTimer = setTimeout(() => {

            if (entry.pending) {

                entry.pending = false;

                updateDeviceCard(
                    entry,
                    entry.device
                );

                showMessage(
                    `${device.device}: geen bevestiging ontvangen`,
                    "error"
                );
            }

        }, 5000);
    }
}


// ==========================================
// Bestaande device-kaart bijwerken
// ==========================================

function updateDeviceCard(entry, device) {

    entry.device = device;

    const card = entry.card;

    function setText(selector, value) {

        card.querySelector(selector)
            .textContent = value;
    }

    setText(".device-name", device.device);
    setText(".sensor-name", device.sensor);
    setText(".device-ip", device.ip || "--");

    setText(
        ".message-count",
        device.message_count ?? 0
    );

    setText(
        ".connected-since",
        formatTime(device.connected_since)
    );

    setText(
        ".last-measurement",
        formatTime(device.last_measurement)
    );

    setText(
        ".current-interval",
        device.interval == null
            ? "--"
            : `${device.interval} ms`
    );


    // --------------------------------------
    // Verbindingsstatus
    // --------------------------------------

    const serverOnline =
        socket &&
        socket.readyState === WebSocket.OPEN;

    const online =
        serverOnline && device.online;

    const status = card.querySelector(
        ".device-status"
    );

    if (!serverOnline) {

        status.textContent = "Status onbekend";
        status.className =
            "device-status status-offline";

    } else if (!device.online) {

        status.textContent = "Offline";
        status.className =
            "device-status status-offline";

    } else if (device.enabled === true) {

        status.textContent = "Online - actief";
        status.className =
            "device-status status-active";

    } else if (device.enabled === false) {

        status.textContent = "Online - gepauzeerd";
        status.className =
            "device-status status-paused";

    } else {

        status.textContent = "Online";
        status.className =
            "device-status status-active";
    }

    setText(
        ".websocket-status",
        !serverOnline
            ? "Onbekend"
            : online
                ? "Verbonden"
                : "Niet verbonden"
    );


    // --------------------------------------
    // Configuratievelden
    // --------------------------------------

    createFieldInputs(entry);

    entry.intervalInput.min =
        minimumInterval(device);

    // BELANGRIJK:
    // Gebruikersinvoer niet overschrijven
    // zolang er niet-opgeslagen wijzigingen zijn.

    if (!entry.dirty && !entry.pending) {

        entry.intervalInput.value =
            device.interval ?? "";

        entry.fieldInputs.forEach(
            (input, field) => {

                input.checked =
                    device.fields?.[field] ?? true;
            }
        );
    }


    // --------------------------------------
    // Knoppen en invoervelden
    // --------------------------------------

    const configurable =
        online &&
        entry.fieldInputs.size > 0 &&
        !entry.pending;

    entry.intervalInput.disabled =
        !configurable;

    entry.fieldInputs.forEach(input => {

        input.disabled =
            !configurable ||
            entry.fieldInputs.size === 1;
    });

    entry.saveButton.disabled = !configurable;

    entry.saveButton.textContent =
        entry.pending
            ? "Wachten op bevestiging..."
            : "Configuratie toepassen";

    entry.pauseButton.disabled =
        !online || device.enabled == null;

    entry.reconnectButton.disabled = !online;
    entry.restartButton.disabled = !online;

    if (device.enabled) {

        entry.pauseButton.textContent = "Pauzeren";
        entry.pauseButton.className = "btn-pause";

    } else {

        entry.pauseButton.textContent = "Hervatten";
        entry.pauseButton.className = "btn-resume";
    }
}


// ==========================================
// Alle devices tonen
// ==========================================

function renderDevices() {

    const summary = document.getElementById(
        "device-summary"
    );

    const serverOnline =
        socket &&
        socket.readyState === WebSocket.OPEN;

    const onlineCount = devices.filter(
        device => device.online
    ).length;

    summary.textContent = serverOnline
        ? `${devices.length} devices geregistreerd` +
          ` - ${onlineCount} online`
        : "Geen verbinding met de WebSocket-server";

    // Verouderde kaarten verwijderen
    // Bijvoorbeeld na herstart van de server.

    const knownIds = new Set(
        devices.map(device => device.device)
    );

    deviceCards.forEach((entry, id) => {

        if (!knownIds.has(id)) {

            clearTimeout(entry.ackTimer);

            entry.card.remove();

            deviceCards.delete(id);
        }
    });

    // Nieuwe of bestaande kaarten verwerken

    devices.forEach(device => {

        let entry = deviceCards.get(device.device);

        if (!entry) {

            entry = createDeviceCard(device);
        }

        updateDeviceCard(entry, device);
    });
}


// ==========================================
// Acknowledgement verwerken
// ==========================================

function processAck(data) {

    const entry = deviceCards.get(data.device);

    if (entry && data.action === "configure") {

        clearTimeout(entry.ackTimer);

        entry.pending = false;

        if (data.success) {

            entry.dirty = false;
            entry.dirtyNotice.hidden = true;

            // Bevestigde configuratie overnemen

            entry.device.interval =
                data.interval;

            entry.device.fields =
                data.fields;

            entry.device.enabled =
                data.enabled;
        }

        updateDeviceCard(entry, entry.device);
    }

    showMessage(
        `${data.device}: ${data.message}`,
        data.success ? "success" : "error"
    );
}


// ==========================================
// WebSocket verbinding
// ==========================================

function connectWebSocket() {

    socket = new WebSocket(WS_URL);


    // Verbinding opgebouwd

    socket.onopen = function() {

        console.log("Config WebSocket verbonden");

        updateConnectionStatus(true);
    };


    // Bericht ontvangen

    socket.onmessage = function(event) {

        try {

            const data = JSON.parse(event.data);

            switch (data.type) {

                case "devices":

                    devices = data.devices;

                    renderDevices();

                    break;


                case "ack":

                    processAck(data);

                    break;


                case "command_sent":

                    console.log(
                        "Commando doorgestuurd:",
                        data
                    );

                    break;


                case "error":

                    showMessage(
                        data.message,
                        "error"
                    );

                    break;


                default:

                    console.log(
                        "Onbekend bericht:",
                        data
                    );
            }

        } catch (error) {

            console.error(
                "Fout bij verwerken bericht:",
                error
            );
        }
    };


    // Verbinding verbroken

    socket.onclose = function() {

        console.log("Config WebSocket verbroken");

        deviceCards.forEach(entry => {

            clearTimeout(entry.ackTimer);

            entry.pending = false;
        });

        updateConnectionStatus(false);

        setTimeout(connectWebSocket, 3000);
    };


    // WebSocket fout

    socket.onerror = function(error) {

        console.error("WebSocket fout:", error);
    };
}


// ==========================================
// Programma starten
// ==========================================

connectWebSocket();