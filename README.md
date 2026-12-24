# Tuinmanager (prototype)

Planning, werkbonnen en facturen voor een tuinman. Werkt op de telefoon, zonder account en zonder server:
alle gegevens staan enkel in de browser van dat toestel.

Op een breed scherm (vanaf 900 px) krijg je een desktopweergave; telefoon en computer synchroniseren niet, dus zet gegevens over met back-up maken en terugzetten.

## Planning en tarieven

- **Planning** toont een dag, week of maand; je keuze wordt op dit toestel onthouden. Op een breed scherm versleep je een werkbon naar een andere dag.
- Per klant kan je bij "Bewerken" een eigen uurtarief en eigen materiaalprijzen instellen. Leeg = de standaardprijs. Een prijs op de afspraak of werkbon zelf gaat voor. Definitieve facturen veranderen nooit.

## Menu op de gsm

Planning, Klanten, Opvolging en **Meer** (Personeel, Materiaal, Instellingen, je bedrijfsnaam). Op een breed scherm staan ze allemaal links.

## Bedrijfsgegevens

- Een nieuwe gebruiker vult eerst naam, adres, btw-nummer, IBAN en uurtarief in. Een IBAN of Belgisch btw-nummer dat niet kan kloppen krijgt een melding, zonder iets te weigeren. Wie al klanten, offertes of facturen heeft, wordt nooit tegengehouden.
- Aanpassen en een logo kiezen doe je via je bedrijfsnaam: onderaan links, op de gsm onder Meer.

## Personeel

- Onder **Personeel** zet je de mensen met wie je werkt: naam, telefoon (optioneel) en een kleur. Werk je alleen, laat de lijst leeg; dan verandert er niets.
- Bij een werkbon of terugkerend onderhoud duid je aan wie het doet. In de planning filter je op persoon.
- Wie erop staat, verandert niets aan uren of bedragen: de gewerkte tijd komt zoals je ze invult op de factuur.
- Zet je iemand op inactief of verwijder je die, dan verdwijnt die uit de geplande werkbonnen. Op afgewerkte werkbonnen blijft de naam staan.

## Materiaal

De tab **Materiaal** bevat een standaardlijst met gewone eenheden, zonder prijzen. Vul je eigen prijs in; pas dan kan je het materiaal kiezen op een werkbon.

## Offertes en werkbonnen

- Een **offerte** maak je vóór het werk: een prijsvoorstel met materiaal, uren en vrije lijnen, als pdf te delen. Ze gebruikt geen factuurnummer.
- Een **werkbon** vul je tijdens of na het werk in: wat echt gedaan is.
- Zegt de klant ja, dan plan je het werk in vanaf de offerte, noteer je er uren op of koppel je een bestaande werkbon. Wat gekoppeld is, zit in de offerteprijs en wordt niet nog eens aangerekend.

## Handtekening en herinneringen

- Op een offerte (akkoord vóór het werk) en op een afgewerkte werkbon (werk uitgevoerd) kan de klant op het scherm tekenen. Dat hoeft niet. Naam, datum en handtekening staan op de pdf. Wijzigt het werk of een bedrag daarna, dan telt de handtekening niet meer. Een getekende offerte komt op akkoord.
- Dit is een getekende bevestiging, geen gekwalificeerde elektronische handtekening.
- Voor een doorgestuurde offerte zonder antwoord en voor een vervallen factuur zet **Herinner** een bericht klaar voor WhatsApp, sms of mail. De app verstuurt zelf niets en onthoudt wanneer je laatst herinnerde. Er staan bewust geen kosten of intresten in de tekst.

## Werkbonnen en gedeeltelijk factureren

- Op een breed scherm is elk van de drie (Offertes, Werkbonnen, Facturen) bij **Opvolging** een bord met één kolom per status; op een gsm een lijst.
- Onder **Opvolging** staan offertes, werkbonnen en facturen, met een filter op klant en op status, en links naar de vorige en volgende stap.
- De app kan niet zien of een bericht echt vertrokken is. Na "Delen" staat een offerte of factuur op doorgestuurd; bij afdrukken of bewaren tik je dat zelf aan.
- **Voorbeeld bekijken** (bij Instellingen) toont verzonnen gegevens in elke status. Ze worden niet bewaard.
- Een werkbon is **afgesloten** zodra alles erop op een factuur staat; de factuur neemt het dan over. Met **Afsluiten** maak je die factuur, of zet je de rest er gratis op.
- Op een conceptfactuur kies je welke lijnen en aantallen erop komen. De rest blijft bij "nog te factureren" tot ze op een volgende factuur staat. Iets gratis geven doe je met een lijn aan prijs 0.

## Nieuwe werkbon en facturen delen

- **+ Werkbon** (bij Planning, Werkbonnen en op de klantfiche) vraagt eerst of het werk nog ingepland moet worden of al uitgevoerd is. Bij al uitgevoerd vul je klant, uren en materiaal in; het komt als afgewerkte werkbon bij Werkbonnen, nog te factureren, aan het uurtarief van de klant.
- Op een factuur stuur je met **Delen** de pdf rechtstreeks door via WhatsApp of mail. Kan het toestel dat niet, dan bewaar je de pdf en voeg je ze zelf toe.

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
Lukt "Afdrukken" niet vanuit de geïnstalleerde app, gebruik dan "Delen" en druk de pdf van daaruit af.

## Back-up

Instellingen → "Back-up maken" geeft één JSON-bestand met alles, ook foto's en logo. Bewaar het buiten de telefoon,
minstens elke week. Terugzetten kan via Instellingen → "Back-up terugzetten" (overschrijft alles op dat toestel).

Wis je de browsergegevens of verlies je de telefoon zonder back-up, dan is alles weg.

## Goed om te weten

- **Proefmodus** staat standaard aan. Facturen krijgen dan het stempel PROEF en een aparte nummering.
- Facturen aan klanten met een btw-nummer moeten sinds 2026 via **Peppol**. Dat doet deze app niet.
- Dit is een prototype: laat de factuurlay-out en btw-keuzes door je boekhouder nakijken voor je ze echt gebruikt.
- Zonder eigen server gebruik je de app op één toestel. Met de synchronisatieserver (zie `server/INSTALL.md`) delen gsm en computer dezelfde gegevens. Dit is een testversie.
