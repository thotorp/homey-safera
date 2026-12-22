Følg Safera Sense-komfyrvakten med Wi-Fi i Homey. Se når komfyralarmen går og når den kvitteres, når matlagingen starter og slutter, og få døgnets temperatur, luftfuktighet og luftkvalitet fra Safera Cloud.

Appen bare lytter. Den kan aldri styre komfyren, kvittere en alarm eller endre en innstilling på komfyrvakten.

Alarmer og matlaging kommer normalt i løpet av sekunder. Målingene kommer én gang i døgnet, like etter midnatt, fordi det er slik Safera leverer dem. Homey kan ikke hente nyere verdier på forespørsel.

Homey er en ekstra varslingskanal, ikke en brannalarm. Meldinger avhenger av internett, Safera Cloud og Homey, og kan bli forsinket eller utebli.

Oppsettet er kort. Du trenger en Safera Cloud-konto der komfyrvakten allerede er lagt til. Legg til enheten i Homey og trykk Logg inn hos Safera. Saferas egen side åpnes, der du logger inn med e-post, Google eller Facebook, trykker Agree, huker av komfyrvakten og trykker Connect. Homey ser aldri passordet ditt.

Når du godtar, sender Safera kontoopplysningene dine og enhetslisten gjennom Homeys webhook-tjeneste til din egen Homey. Appen bruker bare enhetenes id og navn. Utvikleren driver ingen server og lagrer ingenting. Som eier av tilkoblingen kan utvikleren se den siste meldingen i Homeys utviklerverktøy, og bruker det bare til feilsøking.

Meldingene kjennes bare igjen på serienummeret til komfyrvakten, og Safera signerer dem ikke. Noen som kjenner serienummeret ditt, kan derfor sende falske meldinger til din Homey eller, med en viss innsats, motta varslene fra komfyrvakten din. Hold serienummeret for deg selv, og la ikke sikkerheten avhenge av denne appen.

Dette er en uoffisiell fellesskapsapp uten tilknytning til Safera Oy. Det er en første testversjon, og den er ennå ikke prøvd mot en ekte komfyrvakt.
