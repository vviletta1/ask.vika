# chatbotv

Standalone AskVeyza SaaS demo with Stripe Checkout, waitlist/referral capture, and Google Sheets sync.

## 1) Install

```bash
cd /Users/violetta/Projects/chatbotv
npm install
```

## 2) Configure Stripe

```bash
cp .env.example .env
```

Fill these values in `.env`:
- `STRIPE_SECRET_KEY`
- `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`
- `STRIPE_STARTER_PRICE_ID`
- `STRIPE_GROWTH_PRICE_ID`
- `STRIPE_PRO_PRICE_ID`
- `NOTIFICATION_EMAIL` (set to `violettabasdenn@gmail.com`)
- `GOOGLE_SHEET_ID` (set to `1asch8ivEwof9-Zp_2xiu01lVaYluzo80lPonX8tULoY`)
- `GOOGLE_APPS_SCRIPT_URL` (your deployed Apps Script web app URL)

Optional:
- `STRIPE_TRIAL_PLAN` (default: `growth`)
- `STRIPE_TRIAL_DAYS` (default: `14`)

## 3) Run

```bash
npm run dev
```

Open:
- `http://localhost:5500`

## API endpoints

- `GET /api/config`
- `POST /api/create-checkout-session`
- `POST /api/waitlist`
- `POST /api/referral`

Checkout redirects:
- `/success.html`
- `/cancel.html`

Legacy route redirect:
- `/product.html` -> `/how-it-works.html`

## Waitlist / referral storage

Form submissions are saved by the backend in local JSON files:
- `data/waitlist-submissions.json`
- `data/referral-submissions.json`

Submissions are also POSTed to `GOOGLE_APPS_SCRIPT_URL` so they can be appended to Google Sheets and trigger email notifications to `NOTIFICATION_EMAIL`.

## Google Apps Script setup

Create an Apps Script web app and deploy with access set to `Anyone`.

Example `doGet` + `doPost`:

```javascript
function doGet(e) {
  return ContentService
    .createTextOutput(JSON.stringify({
      ok: true,
      status: "ready",
      message: "Health check OK. Use POST for form submissions.",
      timestamp: new Date().toISOString(),
    }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var body = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
  var data = JSON.parse(body);
  var sheet = SpreadsheetApp.openById(data.sheetId).getSheetByName("Sheet1");
  var source = data.source || "";

  if (source === "Waitlist") {
    sheet.appendRow([
      data.timestamp || new Date(),
      data.fullName || "",
      data.email || "",
      data.businessName || "",
      data.businessType || "",
      data.websiteOrBookingLink || "",
      "Waitlist",
    ]);
  } else if (source === "Referral") {
    sheet.appendRow([
      data.timestamp || new Date(),
      data.referrerName || "",
      data.referrerEmail || "",
      data.referredName || "",
      data.referredEmail || "",
      "Referral",
    ]);
  }

  MailApp.sendEmail(
    data.notifyEmail || "violettabasdenn@gmail.com",
    "New AskVeyza Submission",
    JSON.stringify(data, null, 2)
  );

  return ContentService
    .createTextOutput(JSON.stringify({ ok: true }))
    .setMimeType(ContentService.MimeType.JSON);
}
```
