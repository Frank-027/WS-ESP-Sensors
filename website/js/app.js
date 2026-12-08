// ==========================================
// WebSocket instellingen
// ==========================================

const WS_URL =
    `ws://${window.location.hostname}:8000/dashboard`;

const CONFIG_WS_URL =
    `ws://${window.location.hostname}:8000/config`;

const MAX_MEASUREMENTS = 60;

let socket;
let configSocket;

let devices = [];

let dashboardConnected = false;
let configConnected = false;


// ==========================================
// Chart aanmaken
// ==========================================

function createChart(canvasId, label, color) {

    const canvas = document.getElementById(canvasId);

    return new Chart(canvas, {

        type: "line",

        data: {
            labels: [],
            datasets: [{
                label: label,
                data: [],
                borderColor: color,
                backgroundColor: color + "20",
                borderWidth: 2,
                pointRadius: 0,
                tension: 0.2,
                fill: true
            }]
        },

        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,

            scales: {
                x: {
                    ticks: {
                        maxTicksLimit: 6
                    }
                }
            }
        }
    });
}


// ==========================================
// Grafieken initialiseren
// ==========================================

const temperatureChart = createChart(
    "temperatureChart",
    "Temperatuur (°C)",
    "#ea580c"
);

const humidityChart = createChart(
    "humidityChart",
    "Luchtvochtigheid (%)",
    "#2563eb"
);

const pressureChart = createChart(
    "pressureChart",
    "Luchtdruk (hPa)",
    "#9333ea"
);

const distanceChart = createChart(
    "distanceChart",
    "Afstand (cm)",
    "#16a34a"
);


// Grafieken per meetwaarde bijhouden

const charts = {
    temperature: temperatureChart,
    humidity: humidityChart,
    pressure: pressureChart,
    distance: distanceChart
};


// ==========================================
// Meetwaarde toevoegen aan grafiek
// ==========================================

function updateChart(chart, value) {

    const time =
        new Date().toLocaleTimeString("nl-BE");

    chart.data.labels.push(time);

    chart.data.datasets[0].data.push(
        typeof value === "number" &&
        Number.isFinite(value)
            ? value
            : null
    );

    // Enkel de laatste 60 metingen bijhouden

    if (chart.data.labels.length > MAX_MEASUREMENTS) {

        chart.data.labels.shift();
        chart.data.datasets[0].data.shift();

    }

    chart.update("none");
}


// ==========================================
// Meetwaarde tonen in HTML
// ==========================================

function updateValue(elementId, value) {

    const element =
        document.getElementById(elementId);

    if (typeof value !== "number" ||
        !Number.isFinite(value)) {

        element.textContent = "--";

    } else {

        element.textContent = value.toFixed(2);

    }
}


// ==========================================
// BME280 data verwerken
// ==========================================

function processBME280(data) {

    if ("temperature" in data) {

        updateValue(
            "temperature",
            data.temperature
        );

        updateChart(
            temperatureChart,
            data.temperature
        );

    } else {

        updateValue("temperature", null);
    }

    if ("humidity" in data) {

        updateValue(
            "humidity",
            data.humidity
        );

        updateChart(
            humidityChart,
            data.humidity
        );

    } else {

        updateValue("humidity", null);
    }

    if ("pressure" in data) {

        updateValue(
            "pressure",
            data.pressure
        );

        updateChart(
            pressureChart,
            data.pressure
        );

    } else {

        updateValue("pressure", null);
    }
}


// ==========================================
// HC-SR04 data verwerken
// ==========================================

function processHCSR04(data) {

    if ("distance" in data) {

        updateValue("distance", data.distance);

        updateChart(
            distanceChart,
            data.distance
        );
    }
}


// ==========================================
// Datum en tijd formatteren
// ==========================================

function formatTime(value) {

    if (!value) {
        return "--";
    }

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        return "--";
    }

    return date.toLocaleString("nl-BE");
}


// ==========================================
// Algemene verbindingsstatus
// ==========================================

function updateConnectionStatus() {

    const status = document.getElementById(
        "connection-status"
    );

    if (dashboardConnected && configConnected) {

        status.textContent =
            "WebSockets verbonden";

        status.className = "online";

    } else if (dashboardConnected) {

        status.textContent =
            "Device-informatie niet beschikbaar";

        status.className = "offline";

    } else if (configConnected) {

        status.textContent =
            "Meetverbinding verbroken";

        status.className = "offline";

    } else {

        status.textContent = "Niet verbonden";
        status.className = "offline";

    }
}


// ==========================================
// Device status aanpassen
// ==========================================

function setDeviceStatus(
    section,
    statusText,
    statusClass,
    noticeText = ""
) {

    const status = section.querySelector(
        ".dashboard-device-status"
    );

    const notice = section.querySelector(
        ".device-notice"
    );

    const measurements = section.querySelector(
        ".device-measurements"
    );

    status.textContent = statusText;

    status.className =
        `dashboard-device-status status-${statusClass}`;

    // Meetwaarden dimmen indien niet actief

    measurements.classList.toggle(
        "inactive",
        statusClass !== "active"
    );

    // Bijkomende melding tonen

    notice.textContent = noticeText;

    notice.className =
        `device-notice notice-${statusClass}`;

    notice.hidden = noticeText === "";
}


// ==========================================
// Meetwaarden tonen of verbergen
// ==========================================

function updateFieldVisibility(section, device) {

    const fields = device.fields || {};

    const elements = section.querySelectorAll(
        "[data-field]"
    );

    elements.forEach(element => {

        const field = element.dataset.field;

        // Standaard zichtbaar indien onbekend

        const visible = fields[field] !== false;

        // Controleren of zichtbaarheid wijzigt

        const wasHidden = element.hidden;

        element.hidden = !visible;

        // Chart opnieuw schalen wanneer zichtbaar

        if (wasHidden &&
            visible &&
            element.classList.contains("chart-card")) {

            requestAnimationFrame(() => {

                if (charts[field]) {
                    charts[field].resize();
                }

            });
        }
    });
}


// ==========================================
// Device-informatie bijwerken
// ==========================================

function updateDeviceSection(section, device) {

    function setText(selector, value) {

        section.querySelector(selector)
            .textContent = value;
    }

    // Geen betrouwbare device-informatie

    if (!configConnected || !device) {

        setDeviceStatus(
            section,
            "Status onbekend",
            "unknown",
            "Geen actuele device-informatie beschikbaar."
        );

        setText(".device-interval", "--");
        setText(".device-last-measurement", "--");
        setText(".device-message-count", "--");

        return;
    }


    // --------------------------------------
    // Algemene device-informatie
    // --------------------------------------

    setText(
        ".device-interval",
        device.interval == null
            ? "--"
            : `${device.interval} ms`
    );

    setText(
        ".device-last-measurement",
        formatTime(device.last_measurement)
    );

    setText(
        ".device-message-count",
        device.message_count ?? 0
    );


    // --------------------------------------
    // Device status
    // --------------------------------------

    if (!device.online) {

        setDeviceStatus(
            section,
            "Offline",
            "offline",
            "ESP32 niet verbonden. " +
            "De laatst ontvangen meetwaarden worden getoond."
        );

    } else if (device.enabled === false) {

        setDeviceStatus(
            section,
            "Online - gepauzeerd",
            "paused",
            "Datastroom gepauzeerd. " +
            "De laatst ontvangen meetwaarden worden getoond."
        );

    } else if (!dashboardConnected) {

        setDeviceStatus(
            section,
            "Meetverbinding verbroken",
            "unknown",
            "ESP32 is online, maar het dashboard " +
            "ontvangt momenteel geen meetgegevens."
        );

    } else if (device.enabled === true) {

        setDeviceStatus(
            section,
            "Online - actief",
            "active"
        );

    } else {

        setDeviceStatus(
            section,
            "Online - status onbekend",
            "unknown",
            "De actuele meetstatus is niet beschikbaar."
        );
    }


    // --------------------------------------
    // Meetwaarden tonen of verbergen
    // --------------------------------------

    updateFieldVisibility(section, device);
}


// ==========================================
// Alle device-secties bijwerken
// ==========================================

function updateAllDeviceSections() {

    const sections = document.querySelectorAll(
        "section[data-device]"
    );

    sections.forEach(section => {

        const deviceId = section.dataset.device;

        const device = devices.find(
            d => d.device === deviceId
        );

        updateDeviceSection(section, device);
    });
}


// ==========================================
// WebSocket verbinding - meetgegevens
// ==========================================

function connectWebSocket() {

    socket = new WebSocket(WS_URL);


    // Verbinding opgebouwd

    socket.onopen = function() {

        console.log("Dashboard WebSocket verbonden");

        dashboardConnected = true;

        updateConnectionStatus();
        updateAllDeviceSections();
    };


    // Bericht ontvangen

    socket.onmessage = function(event) {

        try {

            const data = JSON.parse(event.data);

            switch (data.device) {

                case "ESP32-01":

                    processBME280(data);
                    break;

                case "ESP32-02":

                    processHCSR04(data);
                    break;

                default:

                    console.log("Onbekend device");
            }

        } catch (error) {

            console.error(
                "Fout bij verwerken meetgegevens:",
                error
            );
        }
    };


    // Verbinding verbroken

    socket.onclose = function() {

        console.log("Dashboard WebSocket verbroken");

        dashboardConnected = false;

        updateConnectionStatus();
        updateAllDeviceSections();

        // Opnieuw verbinden na 3 seconden

        setTimeout(connectWebSocket, 3000);
    };


    // Fout opgetreden

    socket.onerror = function(error) {

        console.error(
            "Dashboard WebSocket fout:",
            error
        );
    };
}


// ==========================================
// WebSocket verbinding - device-informatie
// ==========================================

function connectConfigWebSocket() {

    configSocket = new WebSocket(CONFIG_WS_URL);


    // Verbinding opgebouwd

    configSocket.onopen = function() {

        console.log("Config WebSocket verbonden");

        configConnected = true;

        updateConnectionStatus();
        updateAllDeviceSections();
    };


    // Bericht ontvangen

    configSocket.onmessage = function(event) {

        try {

            const data = JSON.parse(event.data);

            if (data.type === "devices") {

                devices = data.devices;

                updateAllDeviceSections();
            }

        } catch (error) {

            console.error(
                "Fout bij verwerken device-informatie:",
                error
            );
        }
    };


    // Verbinding verbroken

    configSocket.onclose = function() {

        console.log("Config WebSocket verbroken");

        configConnected = false;

        devices = [];

        updateConnectionStatus();
        updateAllDeviceSections();

        // Opnieuw verbinden na 3 seconden

        setTimeout(connectConfigWebSocket, 3000);
    };


    // Fout opgetreden

    configSocket.onerror = function(error) {

        console.error(
            "Config WebSocket fout:",
            error
        );
    };
}


// ==========================================
// Programma starten
// ==========================================

updateAllDeviceSections();

connectWebSocket();

connectConfigWebSocket();