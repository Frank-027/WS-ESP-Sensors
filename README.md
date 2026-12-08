# WebSockets – Van ESP32 tot realtime IoT-dashboard

## 1. Doelstelling

In dit project bouwen we een IoT-applicatie waarin twee ESP32-microcontrollers meetgegevens via WebSockets naar een centrale Python-server sturen. Een webbrowser toont de gegevens onmiddellijk en kan via dezelfde server configuratiecommando's naar de ESP32's sturen.

Na dit project kan je een WebSocket-verbinding opzetten, events verwerken, JSON-berichten uitwisselen, een realtime dashboard bouwen en een bestaande toepassing uitbreiden voor je eigen STEM-proef.

## 2. Architectuur

```mermaid
flowchart LR
    A[ESP32-01 BME280] <-->|WebSocket /sensors| S[Python WebSocket-server :8000]
    B[ESP32-02 HC-SR04] <-->|WebSocket /sensors| S
    S -->|WebSocket /dashboard| D[Live dashboard]
    S <-->|WebSocket /config| C[Configuratiewebsite]
    H[HTTP-server :8081] -->|HTML CSS JS| D
    H -->|HTML CSS JS| C
    S <--> F[(devices.json)]
```

HTTP levert de webpagina's en JavaScript-bestanden. WebSockets houden vervolgens een verbinding open waarover beide partijen berichten kunnen versturen zonder voor elk bericht een nieuw HTTP-request te doen. De WebSocket-handshake begint als een HTTP Upgrade-request; daarna worden WebSocket-frames uitgewisseld.

| Endpoint | Functie |
|---|---|
| `/sensors` | Registratie, metingen, commando's en bevestigingen van ESP32's |
| `/dashboard` | Meetgegevens naar de browser |
| `/config` | Devicestatussen, configuratiecommando's en bevestigingen |

## 3. Bestandsstructuur

```text
WS-ESP-Sensors/
├── README.md
├── .gitignore
├── requirements.txt
├── server_v4.py
├── ESP32-01-BME280/
│   ├── platformio.ini
│   └── src/main.cpp
├── ESP32-02-HCSR04/
│   ├── platformio.ini
│   └── src/main.cpp
└── website/
    ├── index.html
    ├── config.html
    ├── css/
    │   ├── style.css
    │   └── config.css
    └── js/
        ├── app.js
        ├── config.js
        └── chart.umd.min.js
```

`devices.json` wordt lokaal door de server aangemaakt en hoort niet in Git. Chart.js is lokaal beschikbaar zodat het dashboard geen externe CDN nodig heeft.

## 4. Hardware

Benodigd: twee klassieke ESP32 DevKit/WROOM-32-boards, BME280, HC-SR04, weerstanden van 1 kΩ en 1,8 kΩ, breadboards, verbindingsdraden, USB-kabels en een computer of Raspberry Pi op hetzelfde netwerk.

### ESP32-01 – BME280 (I²C)

| BME280 | ESP32 |
|---|---|
| VCC | 3,3 V |
| GND | GND |
| SDA | GPIO21 |
| SCL | GPIO22 |

De sensor levert temperatuur (°C), relatieve luchtvochtigheid (%) en luchtdruk (hPa). Gebruik het I²C-adres van jouw module (doorgaans 0x76 of 0x77). Controleer de pinbenamingen van de module.

### ESP32-02 – HC-SR04

| HC-SR04 | ESP32 |
|---|---|
| VCC | 5 V |
| GND | GND |
| TRIG | GPIO5 |
| ECHO | GPIO18 via spanningsdeler |

```text
ECHO (5 V) --- 1 kΩ ---+--- GPIO18
                       |
                     1,8 kΩ
                       |
                      GND
```

Sluit ECHO nooit rechtstreeks aan op een ESP32-ingang: de spanningsdeler brengt 5 V terug tot ongeveer 3,21 V. De afstand in cm is de echotijd in microseconden maal 0,0343 gedeeld door twee. Bij een timeout wordt `null` verstuurd in plaats van een ongeldige afstand.

## 5. Software en installatie

Installeer Git, Python (getest met 3.13), VS Code en de PlatformIO-extensie. De Python-library `websockets` is vastgelegd op versie 15.0.1. De ESP32-libraries worden door PlatformIO geïnstalleerd volgens de respectieve `platformio.ini`-bestanden.

Kopieer de clone-URL via de groene knop **Code** op de GitHub-pagina van dit project. Vervang `REPOSITORY_URL` hieronder door die URL.

```bash
git clone REPOSITORY_URL
cd WS-ESP-Sensors
```

### Linux, Raspberry Pi en macOS

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Op Raspberry Pi OS kan het nodig zijn eerst `sudo apt install python3-venv` uit te voeren.

### Windows (PowerShell)

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Hier gebruiken we rechtstreeks de Python-interpreter van de virtuele omgeving, zodat activeren via PowerShell niet nodig is.

## 6. Applicatie manueel opstarten

Open twee terminals in de hoofddirectory van het project.

**Terminal 1 – WebSocket-server**

Linux/macOS (activeer eerst de virtuele omgeving):

```bash
source .venv/bin/activate
python server_v4.py
```

Windows:

```powershell
.\.venv\Scripts\python.exe server_v4.py
```

**Terminal 2 – HTTP-server**

Linux/macOS:

```bash
python3 -m http.server 8081 --bind 0.0.0.0 --directory website
```

Windows:

```powershell
py -3 -m http.server 8081 --bind 0.0.0.0 --directory website
```

Laat beide terminals open. Stop een server met Ctrl+C. Poorten 8000 en 8081 moeten vrij zijn. Gebruik niet tegelijk een andere instantie van dezelfde servers.

Zoek het IPv4-adres van de server met `hostname -I` op Raspberry Pi/Linux of `ipconfig` op Windows. Op macOS kan je het adres in de netwerkinstellingen vinden.

Open `http://SERVER_IP:8081/` voor het dashboard en `http://SERVER_IP:8081/config.html` voor configuratie. Vervang SERVER_IP door het werkelijke LAN-adres. Op de server zelf kan je ook `localhost` gebruiken. Gebruik op een ESP32 nooit `localhost` als serveradres.

## 7. ESP32-programmatie

Open elk ESP32-project afzonderlijk in PlatformIO. Pas in `src/main.cpp` de WiFi-gegevens en het IP-adres van de server aan. Gebruik poort 8000 en pad `/sensors`. Controleer het boardtype in `platformio.ini`, compileer en upload. Bekijk de seriële monitor met de baudrate uit het programma.

Publiceer nooit echte WiFi-wachtwoorden in GitHub. Vul ze alleen lokaal in en controleer wijzigingen voor een commit.

### WebSocket-client (vereenvoudigd fragment)

```cpp
WebSocketsClient webSocket;

void setup() {
    // Eerst verbinden met WiFi.
    webSocket.begin("192.168.0.36", 8000, "/sensors");
    webSocket.onEvent(webSocketEvent);
    webSocket.setReconnectInterval(5000);
}

void loop() {
    webSocket.loop();
    // Metingen plannen met millis(), niet met lange delays.
}
```

Vervang het voorbeeld-IP door jouw serveradres. De volledige implementatie staat in `main.cpp`.

| Event | Reactie |
|---|---|
| `WStype_CONNECTED` | Verbinding markeren en device registreren |
| `WStype_DISCONNECTED` | Verbinding als verbroken markeren |
| `WStype_TEXT` | Ontvangen JSON verwerken en eventueel commando uitvoeren |

`webSocket.loop()` moet regelmatig uitgevoerd worden. Met `millis()` kan je metingen plannen zonder de verwerking van inkomende berichten langdurig te blokkeren.

## 8. Het JSON-protocol

WebSockets transporteren berichten; JSON bepaalt in dit project hoe de inhoud gestructureerd is. Het veld `type` bepaalt het berichttype, `device` identificeert de ESP32. Gebruik unieke device-ID's.

### Registratie: ESP32 → server

```json
{"type":"register","device":"ESP32-01","sensor":"BME280","capabilities":["temperature","humidity","pressure"],"interval":2000,"enabled":true,"fields":{"temperature":true,"humidity":true,"pressure":true}}
```

`capabilities` beschrijft welke meetwaarden mogelijk zijn; `fields` bepaalt welke momenteel verstuurd worden. `interval` is in milliseconden. `enabled` geeft aan of metingen actief zijn.

### Metingen: ESP32 → server → dashboard

```json
{"type":"measurement","device":"ESP32-01","sensor":"BME280","temperature":22.54,"humidity":54.23,"pressure":1013.25}
```

```json
{"type":"measurement","device":"ESP32-02","sensor":"HC-SR04","distance":35.67}
```

De BME280 verstuurt standaard om de 2000 ms en de HC-SR04 om de 500 ms. Uitgeschakelde meetvelden worden niet meegestuurd.

### Commando: configuratiewebsite → server → ESP32

```json
{"type":"command","device":"ESP32-01","action":"configure","interval":1000,"fields":{"temperature":true,"humidity":true,"pressure":false}}
```

| Action | Betekenis |
|---|---|
| `configure` | Meetinterval en actieve velden wijzigen |
| `pause` | Metingen stoppen, WebSocket blijft open |
| `resume` | Metingen hervatten |
| `reconnect` | WebSocket verbreken en opnieuw verbinden |
| `restart` | ESP32 herstarten |

Voor de bestaande BME280 geldt een interval van 500–60000 ms; voor de HC-SR04 100–60000 ms. Minstens één meetveld moet actief blijven; gebruik `pause` om alle metingen te stoppen.

### Bevestiging: ESP32 → server → configuratiewebsite

```json
{"type":"ack","device":"ESP32-01","action":"configure","success":true,"message":"Configuratie aangepast","enabled":true,"interval":1000,"fields":{"temperature":true,"humidity":true,"pressure":false}}
```

Een `command_sent` van de server betekent alleen dat het commando verstuurd is. Pas de ACK van de ESP32 bevestigt dat de wijziging werd toegepast. Een negatieve ACK bevat `success:false`.

### Deviceregister: server → configuratieclients

Een bericht met `type: "devices"` bevat een array `devices` met de bekende devices, hun status, configuratie en statistieken. De configuratiewebsite bouwt de kaarten op basis van deze informatie dynamisch op.

## 9. Python-server begrijpen

Lees `server_v4.py` en zoek de volgende onderdelen:

| Onderdeel | Verantwoordelijkheid |
|---|---|
| `handler` | Verbinding routeren volgens het URL-pad |
| `sensor_handler` | Berichten van ESP32's verwerken |
| `register_device` | Device-ID koppelen aan de actieve verbinding |
| `process_measurement` | Meting bewaren en doorsturen |
| `dashboard_handler` | Dashboardclients beheren |
| `config_handler` | Configuratieclients beheren |
| `process_command` | Commando naar de juiste ESP32 routeren |
| `process_ack` | Bevestiging en toegepaste configuratie verwerken |
| `periodic_status_update` | Devicestatistieken periodiek publiceren |

Python gebruikt `asyncio` om meerdere verbindingen gelijktijdig af te handelen. `await` laat andere taken verder werken terwijl een coroutine wacht op I/O. De server gebruikt een dictionary om device-ID's aan WebSocket-verbindingen te koppelen en sets om browserclients bij te houden.

De server stuurt metingen onmiddellijk naar het dashboard. Gewone wijzigingen in tellers en tijdstippen worden gebundeld in statusupdates van ongeveer één seconde; belangrijke gebeurtenissen zoals registratie en ACK worden onmiddellijk gepubliceerd. Dit voorkomt dat de volledige devicelijst voor iedere meting opnieuw verstuurd wordt.

## 10. JavaScript en Chart.js

In `website/js/app.js` worden WebSocket-events gebruikt om metingen te ontvangen en het dashboard te actualiseren. Vereenvoudigd:

```javascript
const socket = new WebSocket(
    `ws://${window.location.hostname}:8000/dashboard`
);

socket.onopen = () => console.log("Verbonden");
socket.onmessage = event => {
    const data = JSON.parse(event.data);
    console.log(data.device, data);
    // Verwerk de meetwaarden en actualiseer de grafiek.
};
socket.onclose = () => console.log("Verbinding verbroken");
socket.onerror = error => console.error(error);
```

De volledige applicatie probeert na een verbroken verbinding opnieuw te verbinden. Ze bewaart maximaal 60 punten per grafiek. De grafieken tonen dus geen vaste tijdsperiode: die hangt af van het meetinterval. De browser ontvangt via een tweede verbinding (`/config`) ook de individuele devicestatussen en bepaalt welke meetvelden zichtbaar zijn.

`website/js/config.js` bouwt configuratiekaarten dynamisch op uit het deviceregister. Een wijziging wordt als JSON-commando verstuurd met `socket.send(JSON.stringify(command))`. De interface wacht op een ACK voordat een wijziging als bevestigd beschouwd wordt.

## 11. Configuratie en verbindingsherstel

De server bewaart de laatst bevestigde instellingen in `devices.json`. Bij een nieuwe registratie vergelijkt hij de actuele ESP32-instellingen met de opgeslagen instellingen en stuurt indien nodig herstelcommando's. De ESP32 hoeft zijn configuratie dus niet zelf permanent op te slaan.

De laatste metingen worden enkel in het geheugen bewaard. Dit project is geen historische databank. Bij een onderbreking kunnen de laatst ontvangen waarden zichtbaar blijven; kijk daarom altijd naar de status en het tijdstip van de laatste meting.

## 12. Testplan en foutzoeken

| Test | Verwacht resultaat |
|---|---|
| Start beide servers | Dashboard en configuratiepagina bereikbaar |
| Start ESP32-01 | Device verschijnt en drie meetwaarden worden getoond |
| Start ESP32-02 | Afstand en grafiek worden getoond |
| Wijzig interval | ESP32 bevestigt; meetsnelheid verandert |
| Schakel luchtdruk uit | Veld verdwijnt uit dashboard |
| Pauzeer device | Geen nieuwe metingen, verbinding blijft actief |
| Hervat device | Metingen komen opnieuw binnen |
| Herstart ESP32 | Automatische registratie en configuratieherstel |
| Verbreek netwerk | Device wordt na detectie offline |
| Herstart server | Opgeslagen instellingen blijven beschikbaar |

Bij problemen:

- Controleer eerst voeding, bedrading en sensorwaarden via de seriële monitor.
- Controleer WiFi, server-IP, poort 8000 en het pad `/sensors`.
- Controleer of beide servers actief zijn en de firewall LAN-verkeer op 8000 en 8081 toelaat. Gebruik geen publieke port forwarding.
- Bekijk de Python-terminal en de browserconsole (F12). In Network → WS kan je WebSocket-berichten inspecteren.
- Controleer JSON-veldnamen, device-ID en berichttype.
- Bij `Address already in use`: stop de oude serverinstantie of kies consequent andere poorten in alle betrokken programma's.

## 13. Uitbreidingsoefening – ESP32-03 met grondvochtigheidssensor

**Opdracht:** voeg een derde ESP32 toe zonder de bestaande werking te verstoren. Gebruik bij voorkeur een capacitieve analoge grondvochtigheidssensor die geschikt is voor 3,3 V. Gebruik bijvoorbeeld GPIO34 (ADC1) op een klassieke ESP32; ADC1 is geschikt voor gebruik terwijl WiFi actief is. Controleer dat de analoge uitgang nooit boven 3,3 V komt.

1. Meet de ruwe ADC-waarde in droge en vochtige omstandigheden. Kalibreer de sensor en bereken een begrensd vochtigheidspercentage van 0–100%. Leg je kalibratie uit.
2. Maak een afzonderlijk PlatformIO-project met device-ID `ESP32-03` en kies een consistente sensornaam, bijvoorbeeld `SOIL-MOISTURE`.
3. Registreer het device met een nieuwe capability `moisture` en verstuur JSON-metingen via `/sensors`. Kies standaard een interval van 2000 ms.
4. Ondersteun de vijf bestaande configuratiecommando's en stuur correcte ACK-berichten terug. Valideer het meetinterval en voorkom dat het enige meetveld uitgeschakeld wordt.
5. Breid het bestaande dashboard uit met een vochtigheidswaarde, een grafiek en individuele statusinformatie. Gebruik dezelfde structuur als voor de andere devices.
6. Controleer of de configuratiewebsite het device automatisch toont. Voeg waar nodig een Nederlandstalig veldlabel toe.
7. Test alle drie de ESP32's tegelijk, inclusief configuratieherstel en een verbroken verbinding. Documenteer je resultaten.

De generieke Python-server zou hiervoor normaal niet aangepast hoeven te worden. Onderzoek zelf of dit klopt. Het live dashboard is daarentegen specifiek opgebouwd voor de twee oorspronkelijke devices en moet uitgebreid worden.

**Op te leveren:** broncode van ESP32-03, gewijzigde webbestanden, kalibratiegegevens, testresultaten en een korte uitleg van de volledige berichtstroom. De oplossing wordt niet meegeleverd.

## 14. Grenzen van deze toepassing

Dit is een educatieve proof-of-concept voor een vertrouwd lokaal netwerk. HTTP en WebSockets zijn niet versleuteld en er is geen authenticatie. Een client die toegang heeft tot de configuratie-endpoint kan commando's sturen. Stel de applicatie niet rechtstreeks bloot aan het internet. Het protocol gebruikt geen unieke command-ID's; bij vertraagde bevestigingen is de correlatie beperkt. Voor productiegebruik zijn bijkomende beveiliging en robuustere foutafhandeling nodig.

Gebruik deze toepassing als vertrekpunt voor je STEM-proef: behoud het communicatieprincipe, maar pas de sensoren, berichtvelden, interface en validatie aan jouw eigen project aan.
