# playdesc – säljassistent för LinkedIn

playdesc tar reda på **vem** som är värd att kontakta på LinkedIn, **varför just nu**, och skriver ett
**personligt meddelande** till var och en, som du sedan skickar från ditt eget LinkedIn-konto. Målet är
färre men bättre samtal i stället för massutskick. AI:n utgår från er *Context* (erbjudande, idealkunder
och tonläge), och integrationen mot LinkedIn går via [LinkupAPI](https://linkupapi.com).

Den här versionen har en enda kund (ett företag) och ingen kundadministration.

## Vad man kan använda tjänsten till

Startsidan har fyra uppgifter. Varje uppgift ger en lista med personer, en förklaring till varför varje
person kom med och ett meddelande eller en connect-förfrågan som går att redigera innan den skickas.

- **Who should I work on today?** (*Work on today*): de 10–20 personer som är mest värda att kontakta just
  nu, sammanställt från alla signaler nedan.
- **Who viewed my profile?** (*Profile viewers*): relevanta personer som har tittat på din LinkedIn-profil
  de senaste 30 dagarna, bedömda av AI:n mot er Context.
- **Who is talking about what we do?** (*Activity*): bevakade kontakter som gör inlägg, kommenterar eller
  reagerar på saker som hör ihop med ert erbjudande. Matchningsnivån går att justera.
- **Who should I reach out to next?** (*Find new people*): nya personer på LinkedIn som passar era
  idealkunder (titlar, bransch, ort), hittade via sökning och rankade av AI:n, med en connect-förfrågan
  till var och en. AI:n kan föreslå sökkriterier utifrån er Context.

Därutöver:

- **Inbox**: svar från de personer du har skrivit till. Du kan svara direkt och få ett svarsförslag
  som bygger på allt som är känt om personen. AI:n kan också researcha personens företag.
- **Cool down**: personer du nyligen har skickat en connect-förfrågan eller ett meddelande till. De
  hålls utanför alla listor tills något nytt händer: när de connectar blir de en ny kontakt, och när de
  svarar hamnar svaret i inkorgen.
- **Daily sending limits** (på startsidan): hur mycket som har skickats från varje konto i förhållande
  till LinkedIns gränser, så att kontot inte riskerar att begränsas.

## Konfiguration (administratörer)

- **Watched**: kontakter vars inlägg, delningar, kommentarer och reaktioner hämtas en gång per dygn
  (ca 3 credits per kontakt i LinkupAPI).
- **New Contacts**: nya kontakter på de anslutna LinkedIn-kontona och deras aktivitet.
- **Context**: dokument i markdown om vad ni gör, till exempel erbjudande, idealkunder, problem ni löser,
  bevis och tonläge. Ladda upp, skriv själv eller låt playdesc läsa er webbplats och skriva ett utkast.
  De aktiva dokumenten används av AI:n.
- **Settings**:
  - **LinkupAPI**: företagets LinkupAPI-nyckel (se nedan).
  - **Sending schedule**: på vilka dagar och tider meddelanden får gå ut. Det som skickas utanför
    fönstret schemaläggs och går iväg automatiskt när nästa fönster öppnar.
  - **AI providers**: Claude (`claude-opus-5-5`) används i första hand och ChatGPT som reserv. Nycklarna
    sparas AES-256-GCM-krypterade med en nyckel härledd från `SESSION_SECRET`. Byts den hemligheten måste
    nycklarna läggas in igen.
  - **Claude connector (MCP)**: en hemlig länk som låter Claude läsa playdescs data.
- **LinkedIn Setup**: vilka LinkedIn-konton som är kopplade, vem som äger vilket konto och vilket som
  är huvudkonto (används för sökningar och bakgrundsjobb). Var och en kopplar sitt eget LinkedIn via
  LinkupAPI:s säkra sida, och playdesc ser aldrig LinkedIn-lösenordet.
- **Webhooks**: nya kontakter skickas som signerad JSON (POST) till valfria adresser, till exempel
  Zapier, Make, n8n eller ert CRM.
- **Users**: bjud in kollegor via e-post eller lägg till dem med lösenord (minst 8 tecken). Rollen
  *User* arbetar med listor, inkorg och utskick, och *Admin* kommer dessutom åt konfigurationen ovan.
  Var och en kan byta sitt eget lösenord. Kontona i `APP_USERS` är fasta administratörskonton som
  alltid fungerar och ändras i Vercel.

Ingenting skickas förrän användaren klickar *Send*.

## Bakgrundsjobb

En gång per dygn (Vercel Cron, `/api/cron/process`) hämtar appen nya kontakter, nätverk och flöden,
bevakade kontakters aktivitet och profilbesökare. AI:n bedömer det nya mot er Context, och
webhooks levereras. Var tionde minut (`/api/cron/send`) skickas schemalagda meddelanden när
sändfönstret är öppet.

## Driftsättning: Vercel + Supabase

1. **Supabase**: koppla en databas via *Vercel → Storage → Supabase* (variablerna läggs in automatiskt,
   och appen läser `DATABASE_URL` eller `POSTGRES_URL`). Du kan också skapa ett projekt på
   [supabase.com](https://supabase.com) och kopiera anslutningssträngen för **Transaction pooler**
   (port 6543) till `DATABASE_URL`. Tabellerna skapas automatiskt första gången appen startar.
2. **Vercel → Settings → Environment Variables**: lägg in

   | Variabel | Värde |
   |---|---|
   | `APP_USERS` | `namn:lösenord`, flera separerade med semikolon, t.ex. `Niklas:hemligt1;Lisa:hemligt2` |
   | `SESSION_SECRET` | Lång slumpsträng (`openssl rand -hex 32`) |
   | `CRON_SECRET` | Lång slumpsträng, skyddar de schemalagda jobben |

   LinkupAPI läggs **inte** in i Vercel (se nedan). Vill du prova utan att något skickas till LinkedIn:
   sätt `LINKUP_MOCK=1`.
3. **Gör en ny deploy** (miljövariabler gäller först efter deploy).
4. **Stäng av Vercel Authentication** under *Settings → Deployment Protection*. Appen har egen
   inloggning, och annars kommer varken användarna eller LinkupAPI:s anrop in.

### LinkupAPI-nyckeln

Första gången en administratör loggar in ber appen om företagets LinkupAPI-nyckel (den finns i
LinkupAPI:s dashboard under *API keys*). Nyckeln kontrolleras direkt mot LinkupAPI och sparas krypterad
i databasen. Den kan bytas eller tas bort under **Settings → LinkupAPI**. Därefter kopplar var och en
sitt eget LinkedIn-konto.

## Köra lokalt

Kräver Node.js 22 eller senare. Utan `DATABASE_URL` används en inbyggd Postgres (PGlite) i `data/pglite`.

```bash
npm install
```

```bash
cp .env.example .env
```

Fyll i `APP_USERS` och sätt `LINKUP_MOCK=1` i `.env` (eller lägg in din LinkupAPI-nyckel i appen efter
inloggning), och starta:

```bash
npm start
```

Öppna http://localhost:3000.

### Testläge

Med `LINKUP_MOCK=1` skickas inget till LinkedIn. Appen använder då påhittade konton och data, så att
allt går att prova utan LinkupAPI-nyckel.

### Tester

```bash
npm test
```

## Kostnad och LinkedIn-gränser

- I LinkupAPI kostar anropen credits (obegränsat på per-seat-pris). Bevakade kontakter kostar ca 3
  credits per kontakt och dygn.
- LinkedIn begränsar antalet connect-förfrågningar och meddelanden per konto. playdesc håller räkningen
  och visar gränserna på startsidan.
- Har en connect-förfrågan nyligen dragits tillbaka kan LinkedIn vägra en ny i cirka 3 veckor. Appen
  säger då till.

## Struktur

```
api/index.js        Vercel-funktion: tar emot alla /api/*-anrop
src/app.js          API, inloggning, webhooks och schemalagda jobb
src/today.js        "Work on today": sammanställer listan och meddelandena
src/viewers.js      Profilbesökare
src/activities.js   Bevakade kontakter och flöden
src/prospects.js    AI-bedömning mot Context och nya personer att kontakta
src/inbox.js        Inkorg och svarsförslag
src/connections.js  Nya kontakter och nätverk
src/limits.js       LinkedIns gränser per konto
src/schedule.js     Sändschema
src/ai.js           Claude / ChatGPT
src/linkup.js       LinkupAPI-klient och testläge
src/mcp.js          Claude connector (MCP)
src/db.js           Postgres-schema (Supabase)
src/config.js       Inställningar och LinkupAPI-koppling
public/             Gränssnittet (HTML/CSS/JS utan byggsteg)
vercel.json         Routning till api/ och Vercel Cron
test/               Tester
```
