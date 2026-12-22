# Synchronisatieserver installeren (testversie)

Voor een test met gratis Tailscale (enkel niet-commercieel gebruik). Nog niet uitgevoerd op een echte Proxmox of NAS.

## 1. Container

Een onbevoorrechte Debian-LXC (1 CPU, 512 MB, 8 GB schijf is ruim voor een test). Geef ze toegang tot `/dev/net/tun`
voor Tailscale, op de Proxmox-host (CTID = nummer van de container), en herstart ze daarna:

    pct set CTID --dev0 /dev/net/tun

Zet in de Proxmox-firewall van de container uitgaand verkeer naar je thuisnetwerk dicht (DNS en gateway wel toelaten).
Geef de container geen klantnaam: die komt in een openbaar certificaatlogboek.

Node 22.13 of nieuwer is nodig (`node --version`). Debian levert vaak een oudere versie; neem dan de LTS van nodejs.org.

## 2. App en gebruiker

Kopieer de hele map (app en `server/`) naar `/opt/tuinplanner`.

    useradd --system --home /var/lib/tuinplanner tuinplanner
    install -d -o tuinplanner -g tuinplanner -m 700 /var/lib/tuinplanner /var/backups/tuinplanner
    cp /opt/tuinplanner/server/*.service /opt/tuinplanner/server/*.timer /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now tuinplanner.service tuinplanner-backup.timer
    cd /opt/tuinplanner
    runuser -u tuinplanner -- env DATA_DIR=/var/lib/tuinplanner node server/admin.mjs gebruiker <naam>

Het wachtwoord is zichtbaar terwijl je het typt.

## 3. Toegang (los van de server)

De server luistert enkel op 127.0.0.1:8787. Met Tailscale:

    tailscale up
    tailscale serve --bg 8787

Zet in de beheerpagina HTTPS-certificaten aan, zet "key expiry" van deze machine uit en deel enkel deze machine
met de tweede gebruiker. Die opent `https://<machine>.<tailnet>.ts.net/`.

Stap je later over op iets anders, dan verandert alleen deze stap. Let op: een nieuw adres betekent op elk toestel
een lege app; daar meld je je opnieuw aan en haal je alles van de server. Synchroniseer eerst.

## 4. Toestellen

1. Op het toestel met de juiste gegevens: oude app, Instellingen → Back-up maken.
2. Nieuwe app openen, op het beginscherm zetten, en daarin de back-up terugzetten.
3. Instellingen → Synchronisatie → Verbinden → "Vullen".
4. Andere toestellen: Verbinden → "Vervangen".

## Beheer

    node server/admin.mjs toestellen          # aangemelde toestellen
    node server/admin.mjs intrekken <nr>      # bv. bij een verloren gsm

Zet er `runuser -u tuinplanner -- env DATA_DIR=/var/lib/tuinplanner` voor, zoals hierboven.

## Back-up

Elke nacht komt er een kopie in `/var/backups/tuinplanner` (30 dagen, plus 12 maanden). Die staat nog **in dezelfde
container** en is niet versleuteld. Zet minstens de Proxmox-back-up van de container aan.
De versleutelde kopie naar de tweede computer moet nog gemaakt worden.

Terugzetten: stop de dienst, kopieer een kopie naar `/var/lib/tuinplanner/tuinplanner.db`, verwijder
`tuinplanner.db-wal` en `-shm`, geef het bestand aan gebruiker `tuinplanner` en start opnieuw.
Toestellen die nieuwere gegevens hadden, koppel je daarna los en verbind je opnieuw.
