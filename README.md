# Verstoppertje met GPS

Eén zoeker, de rest verstopt zich. Om de 5 minuten (instelbaar) krijgt de zoeker de GPS-locatie van alle verstopte spelers, op een radar en met afstand en richting. Spelers zien elkaars locatie nooit.

## Hoe het spel werkt

1. Iemand maakt een spel en krijgt een code van 4 letters. De anderen openen de link of typen de code.
2. De host kiest de zoeker (of laat het willekeurig), de verstoptijd (1 tot 10 min) en het update-interval (1 tot 15 min, standaard 5).
3. Verstoptijd: de zoeker ziet niets en telt. De anderen verstoppen zich.
4. Daarna krijgt de zoeker elke 5 minuten een update met de laatste plek van alle nog niet gevonden spelers. Hij voelt een trilling en hoort een piep.
5. Een verstopte speler ziet een teller tot de volgende update. Gevonden? Tik op "Ik ben gevonden", of de zoeker tikt op "Gevonden".
6. Als iedereen gevonden is, volgt de uitslag en kan de host een nieuwe ronde starten.

Locaties staan alleen op de server tijdens een ronde. De server stuurt ze alleen naar de zoeker, alleen op de update-momenten, en wist ze zodra de ronde eindigt.

## Online zetten

GPS werkt in een telefoonbrowser alleen op een beveiligde (https) pagina. De simpelste weg is een gratis of goedkope hostingdienst voor Node.js-apps. Voorbeeld met Render (voorwaarden en gratis plannen kunnen wijzigen, controleer dat zelf):

1. Zet deze map in een eigen repository op GitHub.
2. Maak op render.com een nieuwe "Web Service" van die repository.
3. Build command: `npm install`. Start command: `npm start`.
4. Open de https-link die Render geeft op je telefoon. Dat is het adres voor alle spelers.

Op een gratis plan kan de server na inactiviteit in slaap vallen, waardoor de eerste keer laden even duurt. Open de pagina dus een minuutje voor je begint. Railway, Fly.io of een eigen server werken op dezelfde manier: `npm install` en `npm start`, de poort komt uit de omgevingsvariabele `PORT`.

## Lokaal proberen

```
npm install
npm start
```

Open daarna http://localhost:3000 in meerdere browservensters. GPS werkt op localhost in de browser van je computer, maar telefoons vragen https.

Snel testen met versnelde tijd: `TIME_SCALE=0.05 npm start` laat 5 minuten 15 seconden duren.

## Tips voor het spelen

- Houd het scherm open en de telefoon wakker. Een telefoon met uitgeschakeld scherm geeft vaak geen GPS meer door. De app vraagt het scherm wakker te blijven, maar niet elke browser staat dat toe. De zoeker ziet er dan bij hoe oud een locatie is.
- GPS is nauwkeurig buiten (vaak 5 tot 15 meter). Binnen, tussen hoge gebouwen of onder bomen kan het tientallen meters afwijken. De radar toont die onzekerheid als een lichte cirkel.
- Spreek speelgrenzen af en kies een veilige plek zonder verkeer. Laat kinderen alleen meedoen onder toezicht en met toestemming van een ouder.
- Iedereen krijgt van de browser een vraag om locatie te delen. Wie weigert, kan wel meespelen maar de zoeker ziet die persoon niet.

## Bestanden

- `server.js`: Node-server met WebSocket, spelkamers en timers
- `index.html`: de volledige app voor op de telefoon
- `package.json`: afhankelijkheden (alleen `ws`)
