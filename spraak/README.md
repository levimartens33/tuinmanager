# Tuinmanager met je stem (proefversie)

Een MCP-server waarmee Claude de planning kan voorlezen en een dagverslag kan noteren. Enkel verzonnen
gegevens. Ze is niet verbonden met de app of de synchronisatieserver.

## Wat kan

- Planning bekijken en klanten zoeken.
- Werkbon inplannen, uitgevoerd werk noteren of een werkbon aanvullen: uren, wie, materiaal, taken, notitie.
- Niet: facturen maken of versturen, verwijderen, klanten aanmaken.

Er is één functie die bewaart. Claude controleert eerst (`controleer_dagverslag`), leest de samenvatting voor en
bewaart pas na een ja, met de code van die controle. Zo is er per dagverslag één toestemming nodig, wordt er
niets anders bewaard dan wat voorgelezen is, en maakt een herhaalde oproep niets dubbel. Materiaal zonder prijs
in de app komt als notitie op de werkbon. Er is geen aparte lijst "na te kijken": op de werkbon staat
"Ingesproken via Claude", en er vertrekt nooit iets zonder dat hij zelf de factuur maakt.

## Proberen

    node --test spraak/spraak.test.mjs
    node spraak/local.mjs

De server moet voor Claude via een publiek https-adres op poort 443 bereikbaar zijn. Twee mogelijkheden:

- Tijdelijk vanaf een computer: `cloudflared tunnel --url http://127.0.0.1:8790`, en zet het geheime pad
  achter het getoonde adres. Werkt zolang die computer aan staat.
- Blijvend: `npx wrangler deploy` vanuit deze map, daarna `npx wrangler secret put SECRET` (minstens 24
  willekeurige tekens). Gebruik een privéaccount, geen account van een werkgever.

In Claude: Connectors, "Add custom connector", het adres dat eindigt op `/mcp`, aanmelding "No sign-in".
Op een Team- of Enterprise-account mag enkel een beheerder dat; neem dan een privéaccount.
Nakijken wat bewaard is: hetzelfde adres zonder `/mcp`.

Zinnen om te proberen:

1. "Wat staat er vandaag op de planning?"
2. "Ik heb bij Peeters de haag gesnoeid, drie en een half uur, met Jef. Vier zakken boomschors en een kuub
   teelaarde. Zet morgen een werkbon om het snoeiafval op te halen." (Er zijn twee families Peeters.)

## Voor echte gegevens nodig

- De server als extra "toestel" op de synchronisatieserver: `sync()` uit `server/server.mjs` gebruiken, zodat
  dezelfde samenvoegregels gelden.
- Aanmelden met OAuth in plaats van een geheim in het adres, en toestellen kunnen intrekken.
- Een publiek adres voor de NAS (Tailscale Funnel of een Cloudflare-tunnel) voor enkel dit onderdeel.
- Klantnamen, adressen en uren gaan dan ook naar Claude. Dat moet de gebruiker weten en willen.
