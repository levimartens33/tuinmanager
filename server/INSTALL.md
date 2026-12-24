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

## Automatisch bijwerken (optioneel)

De server haalt elk uur zelf de nieuwste releasetag `nas-v<nummer>` op. Wat op `main` of een andere branch staat,
komt er niet op. Voor elke update maakt hij een databankkopie in `/var/backups/tuinplanner/voor-update/<tag>`.
Antwoordt de nieuwe versie niet, dan zet hij de vorige terug en probeert die tag niet opnieuw.

**Risico:** wie een tag naar de repository kan pushen, kan code op deze machine zetten, bij de klantgegevens.
Ondertekende tags beperken dat tot wie de private sleutel heeft. Gebruik ze.

Eenmalig, met de hand (het script en de units werken zichzelf niet bij):

    apt-get install -y git openssh-client
    install -m 755 /opt/tuinplanner/server/bijwerken/tuinplanner-bijwerken.sh /usr/local/sbin/tuinplanner-bijwerken
    cp /opt/tuinplanner/server/bijwerken/*.service /opt/tuinplanner/server/bijwerken/*.timer /etc/systemd/system/
    install -d -m 755 /etc/tuinplanner
    echo 'REPO=https://github.com/<eigenaar>/tuinmanager.git' > /etc/tuinplanner/bijwerken.conf

Ondertekening (aanbevolen): zet de publieke SSH-sleutel van wie releases maakt in `/etc/tuinplanner/allowed_signers`,
als één regel `<e-mailadres van de tagger> ssh-ed25519 AAAA...`. Zodra dat bestand bestaat, worden enkel tags
aanvaard die met zo'n sleutel ondertekend zijn. Daarna:

    systemctl daemon-reload
    systemctl enable --now tuinplanner-bijwerken.timer

Een release maken, op de computer met de private sleutel:

    git -c gpg.format=ssh -c user.signingkey=~/.ssh/<sleutel>.pub tag -s -m 'release' nas-v1
    git push origin nas-v1

Nakijken: `journalctl -u tuinplanner-bijwerken`. De databank wordt bij een mislukte update niet automatisch
teruggezet; dat doe je zo nodig met de kopie (zie Terugzetten).

## Spraakkoppeling met Claude (optioneel, nog niet op een echte NAS geprobeerd)

`server/spraak.mjs` laat Claude de planning lezen en werkbonnen noteren, niet factureren of verwijderen. Het is een
apart proces op `127.0.0.1:8788` dat dezelfde databank gebruikt, met dezelfde samenvoegregels als een toestel.
Aanmelden gaat met de gebruiker van de app (OAuth); enkel Claude mag die aanmelding ontvangen.

**Eerst beslissen.** Dit onderdeel moet vanaf het publieke internet bereikbaar zijn (Claude verbindt vanuit de
cloud van Anthropic), en klantnamen, adressen, planning en uren gaan naar Claude. Zet enkel poort 8788 open,
nooit 8787.

Claude aanvaardt enkel https op poort 443. Op de machine van de app is die poort al in gebruik door
`tailscale serve`; Funnel daarop zou ook de app publiek maken. Mogelijkheden, geen van beide geprobeerd:

- een tweede, aparte Tailscale-instantie (eigen naam) met `tailscale funnel --bg 8788`;
- een Cloudflare-tunnel met een eigen domeinnaam, enkel naar poort 8788.

Daarna:

    install -d -m 755 /etc/tuinplanner
    echo 'PUBLIC_URL=https://<publiek-adres>' > /etc/tuinplanner/spraak.conf
    cp /opt/tuinplanner/server/tuinplanner-spraak.service /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now tuinplanner-spraak.service

In Claude: Connectors, "Add custom connector", `https://<publiek-adres>/mcp`. Claude toont dan de aanmeldpagina.

    node server/admin.mjs stem                  # wie is gekoppeld
    node server/admin.mjs stem-intrekken <nr>

Een nieuw wachtwoord voor een gebruiker meldt ook zijn spraakkoppeling af.
