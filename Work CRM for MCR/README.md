# MCR Roofing CRM

This project is a local CRM dashboard for roofing operations.

## Run locally

```bash
npm install
npm start
```

Then open: http://localhost:3000

## PostgreSQL

For online or multi-user use, set `DATABASE_URL` to your PostgreSQL connection string before starting the app:

```powershell
$env:DATABASE_URL = "postgresql://USER:PASSWORD@HOST:5432/DATABASE"
npm start
```

The app creates its `crm_records` table automatically and imports existing records from `crm-data.json` the first time the database is empty. After migration, PostgreSQL is the source of truth. Set `PGSSL=disable` only for a local PostgreSQL server that does not use SSL.

## Login

Default local login:

- Username: `admin`
- Password: `the password`

Viewer login:

- Username: `viewer`
- Password: `view only`

Additional administrator:

- Username: `Anton`
- Password: `423martin`

Set `CRM_USERNAME` and `CRM_PASSWORD` before `npm start` to use different credentials.
Set `CRM_VIEWER_USERNAME` and `CRM_VIEWER_PASSWORD` to change the read-only login.

## Server-to-server integrations

Set `CRM_API_KEY` to a long random value before starting the CRM:

```powershell
$env:CRM_API_KEY = "replace-with-a-long-random-secret"
npm start
```

External programs can then call the protected API with either header:

```http
X-API-Key: replace-with-a-long-random-secret
```

or:

```http
Authorization: Bearer replace-with-a-long-random-secret
```

API-key requests are treated as administrator integration requests. Example:

```js
const response = await fetch('https://your-crm.example.com/api/estimates', {
	headers: { 'X-API-Key': process.env.CRM_API_KEY }
});
const estimates = await response.json();
```

Keep the key in the other program's server-side environment. Do not place it in browser JavaScript or commit it to source control.

## Features

- Dashboard overview
- Lead pipeline board with stage totals, search, and sorting; edit a lead's pipeline stage to move it between columns
- Leads management
- Jobs tracking
- Estimate management
- Customer list
- Reporting snapshot
- Date-range reports
- Single-user login with protected API routes
- PostgreSQL persistence with automatic first-run JSON import
