import asyncio
import json
import os

from copy import deepcopy
from pathlib import Path
from datetime import datetime
from websockets.asyncio.server import serve, broadcast
from websockets.exceptions import ConnectionClosed


HOST = "0.0.0.0"
PORT = 8000

CONFIG_FILE = Path(
    os.environ.get(
        "CONFIG_FILE",
        str(
            Path(__file__).resolve().parent
            / "devices.json"
        )
    )
)

RESTORE_TIMEOUT = 5
STATUS_UPDATE_INTERVAL = 1.0


# ==========================================
# Globale variabelen
# ==========================================

sensor_clients = {}
dashboard_clients = set()
config_clients = set()

devices = {}
laatste_metingen = {}

saved_configurations = {}

# Lopende automatische configuratieherstellingen
restoring_devices = {}

# Lopende manuele configuratiecommando's
pending_commands = {}

# Device registry gewijzigd door sensormetingen
registry_dirty = False

# ==========================================
# Huidige datum en tijd
# ==========================================

def timestamp():

    return datetime.now().astimezone().isoformat(
        timespec="seconds"
    )


# ==========================================
# Opgeslagen configuraties inlezen
# ==========================================

def load_configurations():

    global saved_configurations

    if not CONFIG_FILE.exists():

        saved_configurations = {}

        save_configurations()

        return

    try:

        with CONFIG_FILE.open(
            "r",
            encoding="utf-8"
        ) as file:

            data = json.load(file)

        if not isinstance(data, dict):
            raise ValueError("JSON-object verwacht")

        for device_id, config in data.items():

            if not isinstance(config, dict):
                raise ValueError(
                    f"Ongeldige configuratie: {device_id}"
                )

            if not isinstance(config.get("enabled"), bool):
                raise ValueError(
                    f"Ongeldige enabled: {device_id}"
                )

            if type(config.get("interval")) is not int:
                raise ValueError(
                    f"Ongeldig interval: {device_id}"
                )

            if not isinstance(config.get("fields"), dict):
                raise ValueError(
                    f"Ongeldige fields: {device_id}"
                )

        saved_configurations = data

        print(
            f"{len(saved_configurations)} "
            f"configuraties ingelezen"
        )

    except (OSError, ValueError) as error:

        # Niet starten met een mogelijk corrupt bestand.
        # Zo vermijden we verlies van bestaande instellingen.

        raise RuntimeError(
            f"Configuratiebestand niet leesbaar: {error}"
        ) from error


# ==========================================
# Configuraties permanent opslaan
# ==========================================

def save_configurations():

    temp_file = CONFIG_FILE.with_suffix(".json.tmp")

    try:

        with temp_file.open(
            "w",
            encoding="utf-8"
        ) as file:

            json.dump(
                saved_configurations,
                file,
                indent=4,
                ensure_ascii=False
            )

            file.write("\n")

            file.flush()
            os.fsync(file.fileno())

        # Tijdelijk bestand atomair vervangen

        os.replace(temp_file, CONFIG_FILE)

        print("[STORAGE] Configuraties opgeslagen")

        return True

    except OSError as error:

        print(f"[STORAGE ERROR] {error}")

        return False


# ==========================================
# Permanente instellingen uit device halen
# ==========================================

def get_configuration(device):

    return {
        "sensor": device["sensor"],
        "enabled": device["enabled"],
        "interval": device["interval"],
        "fields": deepcopy(device["fields"])
    }


# ==========================================
# Configuratie permanent bewaren
# ==========================================

def store_device_configuration(device_id):

    device = devices[device_id]

    # Enkel volledige configuraties bewaren

    if not isinstance(device["enabled"], bool):
        return False

    if type(device["interval"]) is not int:
        return False

    if not device["fields"]:
        return False

    configuration = get_configuration(device)

    previous = saved_configurations.get(device_id)

    # Geen schrijfactie indien niets gewijzigd is

    if previous == configuration:
        return True

    saved_configurations[device_id] = configuration

    if not save_configurations():

        # Vorige configuratie behouden bij schrijffout

        if previous is None:

            saved_configurations.pop(device_id, None)

        else:

            saved_configurations[device_id] = previous

        return False

    print(f"[STORAGE] {device_id} bijgewerkt")

    return True


# ==========================================
# JSON bericht verzenden
# ==========================================

async def send_json(websocket, data):

    await websocket.send(json.dumps(data))


# ==========================================
# Device registry doorsturen
# ==========================================

def broadcast_devices():

    global registry_dirty

    bericht = {
        "type": "devices",
        "devices": list(devices.values())
    }

    broadcast(
        config_clients,
        json.dumps(bericht)
    )

    registry_dirty = False

# ==========================================
# Periodieke device status updates
# ==========================================

async def periodic_status_update():

    while True:

        await asyncio.sleep(
            STATUS_UPDATE_INTERVAL
        )

        if registry_dirty:

            broadcast_devices()

# ==========================================
# Foutmelding naar configuratieclients
# ==========================================

def broadcast_error(device_id, message):

    broadcast(
        config_clients,
        json.dumps({
            "type": "error",
            "device": device_id,
            "message": f"{device_id}: {message}"
        })
    )


# ==========================================
# Device record aanmaken
# ==========================================

def create_device_record(device_id, config=None):

    config = config or {}

    return {
        "device": device_id,
        "sensor": config.get("sensor", "Unknown"),
        "online": False,
        "enabled": config.get("enabled"),
        "interval": config.get("interval"),
        "capabilities": list(
            config.get("fields", {}).keys()
        ),
        "fields": deepcopy(
            config.get("fields", {})
        ),
        "ip": None,
        "connected_since": None,
        "last_seen": None,
        "last_measurement": None,
        "message_count": 0,
        "restoring": False
    }


# ==========================================
# Nieuw device registreren
# ==========================================

def register_device(websocket, data):

    device_id = data["device"]

    if device_id not in devices:

        devices[device_id] = create_device_record(
            device_id
        )

    device = devices[device_id]

    sensor_clients[device_id] = websocket

    device["online"] = True
    device["ip"] = websocket.remote_address[0]
    device["connected_since"] = timestamp()
    device["last_seen"] = timestamp()

    for field in [
        "sensor",
        "enabled",
        "interval",
        "capabilities",
        "fields"
    ]:

        if field in data:

            device[field] = data[field]

    print(f"Device geregistreerd: {device_id}")

    broadcast_devices()

    return device_id


# ==========================================
# Configuratieherstel beëindigen
# ==========================================

def finish_restore(device_id, success, message):

    state = restoring_devices.pop(
        device_id,
        None
    )

    if state is not None:

        timer = state.get("timer")

        if timer is not None:
            timer.cancel()

    if device_id in devices:

        devices[device_id]["restoring"] = False

    print(f"[RESTORE] {device_id}: {message}")

    if not success:

        broadcast_error(device_id, message)

    broadcast_devices()


# ==========================================
# Timeout configuratieherstel
# ==========================================

async def restore_timeout(device_id, state):

    await asyncio.sleep(RESTORE_TIMEOUT)

    if restoring_devices.get(device_id) is state:

        # Vermijden dat de timeout-task zichzelf annuleert

        state["timer"] = None

        finish_restore(
            device_id,
            False,
            "Timeout tijdens configuratieherstel"
        )


# ==========================================
# Herstelcommando versturen
# ==========================================

async def send_restore_command(device_id, command):

    state = restoring_devices[device_id]

    timer = state.get("timer")

    if timer is not None:
        timer.cancel()

    state["action"] = command["action"]

    target = sensor_clients.get(device_id)

    if target is None:

        finish_restore(
            device_id,
            False,
            "Device offline tijdens herstel"
        )

        return

    state["timer"] = asyncio.create_task(
        restore_timeout(device_id, state)
    )

    try:

        await send_json(target, command)

        print(
            f"[RESTORE COMMAND] "
            f"{device_id}: {command}"
        )

    except ConnectionClosed:

        finish_restore(
            device_id,
            False,
            "Verbinding verbroken tijdens herstel"
        )


# ==========================================
# Actieve of gepauzeerde toestand herstellen
# ==========================================

async def restore_enabled_state(device_id):

    state = restoring_devices[device_id]

    desired = state["desired"]

    device = devices[device_id]

    if device["enabled"] == desired["enabled"]:

        finish_restore(
            device_id,
            True,
            "Configuratie volledig hersteld"
        )

        return

    action = (
        "resume"
        if desired["enabled"]
        else "pause"
    )

    await send_restore_command(
        device_id,
        {
            "type": "command",
            "device": device_id,
            "action": action
        }
    )


# ==========================================
# Opgeslagen configuratie herstellen
# ==========================================

async def restore_configuration(device_id):

    device = devices[device_id]

    # Nieuw device: standaardconfiguratie bewaren

    if device_id not in saved_configurations:

        print(
            f"[RESTORE] Nieuw device: {device_id}"
        )

        if not store_device_configuration(device_id):

            broadcast_error(
                device_id,
                "Configuratie niet opgeslagen"
            )

        return

    desired = deepcopy(
        saved_configurations[device_id]
    )

    current = get_configuration(device)

    # Controleren of het sensortype nog overeenkomt

    if desired["sensor"] != current["sensor"]:

        broadcast_error(
            device_id,
            "Opgeslagen sensortype komt niet overeen"
        )

        return

    # Geen herstel nodig indien configuratie identiek

    if current == desired:

        print(
            f"[RESTORE] {device_id}: "
            f"configuratie reeds correct"
        )

        return

    # Herstelproces initialiseren

    restoring_devices[device_id] = {
        "desired": desired,
        "action": None,
        "timer": None
    }

    device["restoring"] = True

    broadcast_devices()

    # Meetinterval en meetwaarden vergelijken

    configuration_changed = (
        current["interval"] != desired["interval"]
        or
        current["fields"] != desired["fields"]
    )

    if configuration_changed:

        await send_restore_command(
            device_id,
            {
                "type": "command",
                "device": device_id,
                "action": "configure",
                "interval": desired["interval"],
                "fields": desired["fields"]
            }
        )

    else:

        # Enkel enabled-toestand moet gewijzigd worden

        await restore_enabled_state(device_id)


# ==========================================
# ACK tijdens automatisch herstel verwerken
# ==========================================

async def process_restore_ack(device_id, data):

    state = restoring_devices.get(device_id)

    if state is None:
        return

    if data.get("action") != state["action"]:
        return

    timer = state.get("timer")

    if timer is not None:
        timer.cancel()

    if data.get("success") is not True:

        finish_restore(
            device_id,
            False,
            "ESP32 heeft herstelcommando geweigerd"
        )

        return

    desired = state["desired"]
    device = devices[device_id]

    if data["action"] == "configure":

        # Controleren of instellingen effectief
        # overeenkomen met gewenste configuratie

        if (
            device["interval"] != desired["interval"]
            or
            device["fields"] != desired["fields"]
        ):

            finish_restore(
                device_id,
                False,
                "Bevestigde configuratie wijkt af"
            )

            return

        # Daarna eventueel pause of resume uitvoeren

        await restore_enabled_state(device_id)

    elif data["action"] in ["pause", "resume"]:

        success = (
            device["enabled"] == desired["enabled"]
        )

        finish_restore(
            device_id,
            success,
            "Configuratie volledig hersteld"
            if success
            else "Enabled-toestand wijkt af"
        )


# ==========================================
# Meetwaarden verwerken
# ==========================================

def process_measurement(device_id, data):

    global registry_dirty

    device = devices[device_id]

    device["last_seen"] = timestamp()
    device["last_measurement"] = timestamp()
    device["message_count"] += 1

    # Laatste meetwaarden bewaren

    laatste_metingen[device_id] = data

    print(f"[{device_id}] {data}")

    # Meetwaarden onmiddellijk naar dashboards

    broadcast(
        dashboard_clients,
        json.dumps(data)
    )

    # Registry markeren als gewijzigd
    # De achtergrondtaak zal deze versturen

    registry_dirty = True


# ==========================================
# Bevestiging van ESP32 verwerken
# ==========================================

async def process_ack(device_id, data):

    device = devices[device_id]

    device["last_seen"] = timestamp()

    success = data.get("success") is True
    action = data.get("action")

    if success:

        for field in [
            "enabled",
            "interval",
            "fields"
        ]:

            if field in data:

                device[field] = data[field]

    print(f"[ACK] {device_id}: {data}")

    # --------------------------------------
    # Automatisch configuratieherstel
    # --------------------------------------

    if device_id in restoring_devices:

        await process_restore_ack(
            device_id,
            data
        )

    # --------------------------------------
    # Manueel configuratiecommando
    # --------------------------------------

    elif pending_commands.get(device_id) == action:

        pending_commands.pop(device_id, None)

        if success and action in [
            "configure",
            "pause",
            "resume"
        ]:

            if not store_device_configuration(device_id):

                data = {
                    **data,
                    "message": (
                        "Toegepast op ESP32, maar "
                        "permanente opslag mislukt"
                    )
                }

                broadcast_error(
                    device_id,
                    "Permanente opslag mislukt"
                )

    # ACK naar configuratiepagina sturen

    broadcast(
        config_clients,
        json.dumps(data)
    )

    broadcast_devices()


# ==========================================
# Sensor WebSocket
# ==========================================

async def sensor_handler(websocket):

    device_id = None

    print(
        f"Sensorverbinding: "
        f"{websocket.remote_address}"
    )

    try:

        async for message in websocket:

            try:

                data = json.loads(message)

                if not isinstance(data, dict):
                    raise ValueError("JSON-object verwacht")

                incoming_id = data["device"]

                if not isinstance(incoming_id, str):
                    raise ValueError("Ongeldige Device ID")

                message_type = data.get(
                    "type",
                    "measurement"
                )

                # Eerste bericht van ESP32

                if device_id is None:

                    old_socket = sensor_clients.get(
                        incoming_id
                    )

                    if old_socket is not None:

                        await old_socket.close(
                            code=1008,
                            reason="Nieuwe verbinding"
                        )

                    device_id = register_device(
                        websocket,
                        data
                    )

                    if message_type == "register":

                        await restore_configuration(
                            device_id
                        )

                        continue

                # Device ID mag niet wijzigen

                if incoming_id != device_id:
                    raise ValueError("Device ID gewijzigd")

                # Enkel huidige verbinding verwerken

                if sensor_clients.get(device_id) != websocket:
                    break

                # Bericht verwerken

                if message_type == "register":

                    register_device(websocket, data)

                    if device_id not in restoring_devices:

                        await restore_configuration(
                            device_id
                        )

                elif message_type == "measurement":

                    process_measurement(device_id, data)

                elif message_type == "ack":

                    await process_ack(device_id, data)

                else:

                    print(
                        f"Onbekend berichttype: "
                        f"{message_type}"
                    )

            except (
                json.JSONDecodeError,
                KeyError,
                TypeError,
                ValueError
            ) as error:

                print(f"Ongeldig bericht: {error}")

    except ConnectionClosed:

        pass

    finally:

        if device_id is not None:

            if sensor_clients.get(device_id) == websocket:

                sensor_clients.pop(device_id, None)

                pending_commands.pop(device_id, None)

                devices[device_id]["online"] = False

                if device_id in restoring_devices:

                    finish_restore(
                        device_id,
                        False,
                        "Device offline tijdens herstel"
                    )

                print(f"Device offline: {device_id}")

                broadcast_devices()


# ==========================================
# Dashboard WebSocket
# ==========================================

async def dashboard_handler(websocket):

    dashboard_clients.add(websocket)

    print(
        f"Dashboard verbonden: "
        f"{len(dashboard_clients)}"
    )

    try:

        for data in list(laatste_metingen.values()):

            await send_json(websocket, data)

        await websocket.wait_closed()

    except ConnectionClosed:

        pass

    finally:

        dashboard_clients.discard(websocket)

        print(
            f"Dashboard verbinding verbroken: "
            f"{len(dashboard_clients)}"
        )


# ==========================================
# Timeout manueel commando
# ==========================================

async def command_timeout(device_id, action, target):

    await asyncio.sleep(5)

    if (
        sensor_clients.get(device_id) is target
        and pending_commands.get(device_id) == action
    ):

        pending_commands.pop(device_id, None)

        broadcast_error(
            device_id,
            "Geen bevestiging ontvangen"
        )


# ==========================================
# Configuratiecommando verwerken
# ==========================================

async def process_command(websocket, data):

    device_id = data.get("device")
    action = data.get("action")

    allowed_actions = [
        "configure",
        "pause",
        "resume",
        "reconnect",
        "restart"
    ]

    if not isinstance(device_id, str):

        await send_json(websocket, {
            "type": "error",
            "message": "Ongeldige Device ID"
        })

        return

    if action not in allowed_actions:

        await send_json(websocket, {
            "type": "error",
            "device": device_id,
            "message": "Onbekend commando"
        })

        return

    target = sensor_clients.get(device_id)

    if target is None:

        await send_json(websocket, {
            "type": "error",
            "device": device_id,
            "message": "Device is offline"
        })

        return

    # Geen manuele commando's tijdens herstel

    if device_id in restoring_devices:

        await send_json(websocket, {
            "type": "error",
            "device": device_id,
            "message": "Configuratieherstel bezig"
        })

        return

    # Maximaal één lopend commando per device

    if device_id in pending_commands:

        await send_json(websocket, {
            "type": "error",
            "device": device_id,
            "message": "Vorig commando nog niet bevestigd"
        })

        return

    pending_commands[device_id] = action

    timeout_task = asyncio.create_task(
        command_timeout(device_id, action, target)
    )

    try:

        await send_json(target, data)

        print(
            f"[COMMAND] {device_id}: {data}"
        )

        await send_json(websocket, {
            "type": "command_sent",
            "device": device_id,
            "action": action
        })

    except ConnectionClosed:

        timeout_task.cancel()

        pending_commands.pop(device_id, None)

        await send_json(websocket, {
            "type": "error",
            "device": device_id,
            "message": "Verbinding verbroken"
        })


# ==========================================
# Configuratie WebSocket
# ==========================================

async def config_handler(websocket):

    config_clients.add(websocket)

    print("Configuratieclient verbonden")

    try:

        await send_json(websocket, {
            "type": "devices",
            "devices": list(devices.values())
        })

        async for message in websocket:

            try:

                data = json.loads(message)

                if not isinstance(data, dict):
                    raise ValueError("JSON-object verwacht")

                message_type = data.get("type")

                if message_type == "command":

                    await process_command(
                        websocket,
                        data
                    )

                elif message_type == "get_devices":

                    await send_json(websocket, {
                        "type": "devices",
                        "devices": list(devices.values())
                    })

            except (
                json.JSONDecodeError,
                TypeError,
                ValueError
            ):

                await send_json(websocket, {
                    "type": "error",
                    "message": "Ongeldig JSON-bericht"
                })

    except ConnectionClosed:

        pass

    finally:

        config_clients.discard(websocket)

        print("Configuratieclient disconnected")


# ==========================================
# WebSocket router
# ==========================================

async def handler(websocket):

    path = websocket.request.path

    if path == "/sensors":

        await sensor_handler(websocket)

    elif path == "/dashboard":

        await dashboard_handler(websocket)

    elif path == "/config":

        await config_handler(websocket)

    else:

        await websocket.close(
            code=1008,
            reason="Onbekend endpoint"
        )


# ==========================================
# Main
# ==========================================

async def main():

    print("====================================")
    print("IoT WebSocket Server V4")
    print(f"Listening on port {PORT}")
    print("------------------------------------")
    print("Sensors:    /sensors")
    print("Dashboard:  /dashboard")
    print("Config:     /config")
    print(f"Storage:    {CONFIG_FILE}")
    print(f"Status update: {STATUS_UPDATE_INTERVAL}s")
    print("====================================")

    # Permanente configuraties inlezen

    load_configurations()

    # Ook offline devices zichtbaar maken

    for device_id, config in saved_configurations.items():

        devices[device_id] = create_device_record(
            device_id,
            config
        )

    async with serve(
        handler,
        HOST,
        PORT,
        ping_interval=20,
        ping_timeout=20
    ):

        # Periodieke achtergrondtaak starten

        status_task = asyncio.create_task(
            periodic_status_update()
        )

        try:

            await asyncio.Future()

        finally:

            # Achtergrondtaak netjes stoppen

            status_task.cancel()

            try:

                await status_task

            except asyncio.CancelledError:

                pass

if __name__ == "__main__":

    try:

        asyncio.run(main())

    except KeyboardInterrupt:

        print("\nWebSocket server gestopt")