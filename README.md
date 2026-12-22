# Tuinmanager (prototype)

Planning, werkbonnen en facturen voor een tuinman. Werkt op de telefoon, zonder account en zonder server:
alle gegevens staan enkel in de browser van dat toestel.

Op een breed scherm (vanaf 900 px) krijg je een desktopweergave; telefoon en computer synchroniseren niet, dus zet gegevens over met back-up maken en terugzetten.

## Planning en tarieven

- **Planning** toont een dag, week of maand; je keuze wordt op dit toestel onthouden. Op een breed scherm versleep je een klus naar een andere dag.
- Per klant kan je bij "Bewerken" een eigen uurtarief en eigen materiaalprijzen instellen. Leeg = de standaardprijs uit Instellingen. Een prijs op de afspraak of klus zelf gaat voor. Definitieve facturen veranderen nooit.

## Lokaal starten

```sh
cd app
python3 -m http.server 8000
```

Open daarna <http://localhost:8000>. Rechtstreeks `index.html` openen werkt niet.

Testen van de rekenlogica: `node --test`

## Op het startscherm zetten

Dit kan pas nadat de map op een **https**-adres staat (elke statische hosting volstaat).

- **iPhone (Safari):** adres openen, deelknop, "Zet op beginscherm".
- **Android (Chrome):** adres openen, menu (drie puntjes), "App installeren" of "Toevoegen aan startscherm".

Begin meteen in de geïnstalleerde app: op iPhone heeft die een eigen opslag, los van Safari.
Lukt "PDF / afdrukken" niet vanuit de geïnstalleerde app, zet dan een back-up over naar Safari en druk daar af.

## Back-up

Instellingen → "Back-up maken" geeft één JSON-bestand met alles, ook foto's en logo. Bewaar het buiten de telefoon,
minstens elke week. Terugzetten kan via Instellingen → "Back-up terugzetten" (overschrijft alles op dat toestel).

Wis je de browsergegevens of verlies je de telefoon zonder back-up, dan is alles weg.

## Goed om te weten

- **Proefmodus** staat standaard aan. Facturen krijgen dan het stempel PROEF en een aparte nummering.
- Facturen aan klanten met een btw-nummer moeten sinds 2026 via **Peppol**. Dat doet deze app niet.
- Dit is een prototype: laat de factuurlay-out en btw-keuzes door je boekhouder nakijken voor je ze echt gebruikt.
- Zonder eigen server gebruik je de app op één toestel. Met de synchronisatieserver (zie `server/INSTALL.md`) delen gsm en computer dezelfde gegevens. Dit is een testversie.
