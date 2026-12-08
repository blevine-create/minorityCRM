const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createApp, normalizeLeadStage, LEAD_PIPELINE_STAGES } = require('../server');

async function login(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'the password' })
  });
  return response.headers.get('set-cookie').split(';')[0];
}

async function loginAsViewer(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'viewer', password: 'view only' })
  });
  return response.headers.get('set-cookie').split(';')[0];
}

async function loginAsAnton(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Anton', password: '423martin' })
  });
  return response.headers.get('set-cookie').split(';')[0];
}

test('GET /api/overview returns overview data', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const response = await fetch(`http://127.0.0.1:${port}/api/overview`, { headers: { Cookie: await login(port) } });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.ok(body.totalLeads >= 0);
    assert.ok(body.bookedJobs >= 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('an estimate can create a searchable contract draft', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const estimateResponse = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Contract Customer', email: 'contract@example.com', project: 'Roof Contract', propertyAddress: '123 Contract Ave', lineItems: [{ description: 'Roof', quantity: 1, unitPrice: 5000 }], status: 'Approved' })
    });
    const estimate = await estimateResponse.json();

    const contractResponse = await fetch(`http://127.0.0.1:${port}/api/contracts/from-estimate/${estimate.id}`, {
      method: 'POST',
      headers: { Cookie: cookie }
    });
    const contract = await contractResponse.json();

    assert.equal(contractResponse.status, 201);
    assert.equal(contract.estimateId, estimate.id);
    assert.equal(contract.customer, 'Contract Customer');
    assert.equal(contract.total, 5000);

    const listResponse = await fetch(`http://127.0.0.1:${port}/api/contracts`, { headers: { Cookie: cookie } });
    const contracts = await listResponse.json();
    assert.equal(listResponse.status, 200);
    assert.ok(contracts.some((item) => String(item.id) === String(contract.id)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('contract DocuSign sending reports missing configuration clearly', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);
  const keys = ['DOCUSIGN_INTEGRATION_KEY','DOCUSIGN_USER_ID','DOCUSIGN_PRIVATE_KEY','DOCUSIGN_PRIVATE_KEY_PATH'];
  const oldValues = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  keys.forEach((key) => delete process.env[key]);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const estimateResponse = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Sign Test', email: 'sign@example.com', project: 'Roof', lineItems: [{ description: 'Roof', quantity: 1, unitPrice: 1000 }] })
    });
    const estimate = await estimateResponse.json();
    const contractResponse = await fetch(`http://127.0.0.1:${port}/api/contracts/from-estimate/${estimate.id}`, { method: 'POST', headers: { Cookie: cookie } });
    const contract = await contractResponse.json();

    const sendResponse = await fetch(`http://127.0.0.1:${port}/api/contracts/${contract.id}/send-docusign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ signerEmail: 'sign@example.com', signerName: 'Sign Test' })
    });
    const body = await sendResponse.json();

    assert.equal(sendResponse.status, 503);
    assert.match(body.error, /DocuSign configuration missing/);
  } finally {
    keys.forEach((key) => {
      if (oldValues[key]) process.env[key] = oldValues[key];
      else delete process.env[key];
    });
    await new Promise((resolve) => server.close(resolve));
  }
});

test('expanded lead details are saved and updated', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Detailed Lead', phone: '555-0001', email: 'lead@example.com', address: '123 Main St', city: 'Baltimore', state: 'MD', zip: '21201', source: 'Referral', sourceMonth: 'December', assignee: 'Nate', projectType: 'Residential', roofType: 'Architectural shingle', roofSize: '30 squares', roofPitch: '6/12', followUpDate: '2026-12-10', nextActionDate: '2026-12-12', notes: 'Dog in backyard', stage: 'Inspection Scheduled' })
    });
    const created = await createResponse.json();

    assert.equal(createResponse.status, 201);
    assert.equal(created.email, 'lead@example.com');
    assert.equal(created.address, '123 Main St');
    assert.equal(created.assignee, 'Nate');
    assert.equal(created.roofType, 'Architectural shingle');
    assert.equal(created.followUpDate, '2026-12-10');
    assert.equal(created.stage, 'Inspection Scheduled');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('contingency DocuSign sending reports missing configuration clearly', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);
  const keys = ['DOCUSIGN_INTEGRATION_KEY','DOCUSIGN_USER_ID','DOCUSIGN_PRIVATE_KEY','DOCUSIGN_PRIVATE_KEY_PATH'];
  const oldValues = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  keys.forEach((key) => delete process.env[key]);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/contingencies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ ownerNames: 'Owner', ownerEmail: 'owner@example.com', propertyAddress: '123 Main St' })
    });
    const contingency = await createResponse.json();

    const sendResponse = await fetch(`http://127.0.0.1:${port}/api/contingencies/${contingency.id}/send-docusign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ signerEmail: 'owner@example.com', signerName: 'Owner' })
    });
    const body = await sendResponse.json();

    assert.equal(sendResponse.status, 503);
    assert.match(body.error, /DocuSign configuration missing/);
  } finally {
    keys.forEach((key) => {
      if (oldValues[key]) process.env[key] = oldValues[key];
      else delete process.env[key];
    });
    await new Promise((resolve) => server.close(resolve));
  }
});

test('contingency PDF keeps template text and populates owner fields', async () => {
  const { PDFDocument } = require('pdf-lib');
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/contingencies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ ownerNames: 'Test Owner', ownerEmail: 'test@example.com', propertyAddress: '123 Test St', city: 'Baltimore', state: 'MD', zip: '21201', insuranceCarrier: 'Test Insurance', claimNumber: 'CLAIM-123', slopeFront: true, areaMainRoof: true })
    });
    const contingency = await createResponse.json();

    const pdfResponse = await fetch(`http://127.0.0.1:${port}/api/contingencies/${contingency.id}/pdf`, { headers: { Cookie: cookie } });
    assert.equal(pdfResponse.status, 200);
    assert.equal(pdfResponse.headers.get('content-type'), 'application/pdf');

    const bytes = new Uint8Array(await pdfResponse.arrayBuffer());
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPages().length, 1);

    const form = pdf.getForm();
    assert.equal(form.getTextField('owner_names').getText(), 'Test Owner');
    assert.equal(form.getTextField('property_address').getText(), '123 Test St');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('lead stages are restricted to the approved pipeline list', async () => {
  assert.equal(LEAD_PIPELINE_STAGES.length, 13);
  assert.equal(normalizeLeadStage('estimate is needed'), 'Estimate is Needed');
  assert.equal(normalizeLeadStage('Unknown stage'), 'New Lead');
  assert.equal(normalizeLeadStage('Lost'), 'Lost');
});

test('POST /api/leads creates a new lead', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const response = await fetch(`http://127.0.0.1:${port}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        customer: 'New Test Customer',
        phone: '(210) 555-1001',
        source: 'Website',
        value: 4000,
        status: 'Qualified',
        nextAction: 'Follow up tomorrow',
        stage: 'New'
      })
    });

    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.customer, 'New Test Customer');
    assert.equal(body.value, 4000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/estimates calculates a detailed estimate', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const response = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        customer: 'Estimate Customer',
        project: 'Full roof replacement',
        lineItems: [
          { description: 'Shingles', quantity: 20, unitPrice: 125 },
          { description: 'Underlayment', quantity: 1, unitPrice: 450 }
        ],
        discount: 100,
        taxRate: 6
      })
    });

    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.subtotal, 2950);
    assert.equal(body.tax, 171);
    assert.equal(body.total, 3021);
    assert.equal(body.lineItems.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/estimates includes a richer cost breakdown when details are provided', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const response = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        customer: 'Estimate Detail Customer',
        project: 'Detailed roof replacement',
        lineItems: [
          { category: 'Materials', description: 'Architectural shingles', quantity: 20, unitPrice: 125, materialCost: 2500 },
          { category: 'Labor', description: 'Installation labor', quantity: 1, unitPrice: 800, laborCost: 800, notes: 'Crew install' }
        ],
        discount: 50,
        taxRate: 8
      })
    });

    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.lineItems[0].category, 'Materials');
    assert.equal(body.lineItems[1].category, 'Labor');
    assert.equal(body.estimateSummary.materials, 2500);
    assert.equal(body.estimateSummary.labor, 800);
    assert.equal(body.estimateSummary.subtotal, 3300);
    assert.equal(body.total, 3510);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/estimates preserves roofing project details', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const response = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        customer: 'Roof Detail Customer',
        project: 'Complete roof replacement',
        propertyAddress: '123 Main Street, San Antonio, TX 78201',
        roofType: 'Asphalt shingle',
        roofArea: 2800,
        roofPitch: '6/12',
        existingLayers: 2,
        stories: 2,
        warranty: '10-year workmanship',
        scope: 'Tear off existing layers and install new shingles.',
        exclusions: 'Gutter replacement excluded.',
        paymentTerms: '50% deposit, balance at completion.',
        lineItems: [{ category: 'Materials', description: 'Architectural shingles', quantity: 28, unitPrice: 125, materialCost: 3500 }]
      })
    });

    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.propertyAddress, '123 Main Street, San Antonio, TX 78201');
    assert.equal(body.roofType, 'Asphalt shingle');
    assert.equal(body.roofArea, 2800);
    assert.equal(body.existingLayers, 2);
    assert.equal(body.paymentTerms, '50% deposit, balance at completion.');
    assert.equal(body.estimateSummary.materials, 3500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/reports filters records by an inclusive date range', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const create = (path, body) => fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body)
    });

    await create('/api/leads', { customer: 'In range', value: 5000, createdAt: '2026-08-10T12:00:00.000Z' });
    await create('/api/leads', { customer: 'Out of range', value: 9000, createdAt: '2026-08-01T12:00:00.000Z' });
    await create('/api/jobs', { customer: 'In range job', value: 3000, createdAt: '2026-08-10T15:00:00.000Z' });
    await create('/api/estimates', { customer: 'In range estimate', createdAt: '2026-08-10T16:00:00.000Z', lineItems: [{ description: 'Roof', quantity: 1, unitPrice: 4000 }] });

    const response = await fetch(`http://127.0.0.1:${port}/api/reports?from=2026-08-10&to=2026-08-10`, { headers: { Cookie: cookie } });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.leads, 1);
    assert.equal(body.jobs, 1);
    assert.equal(body.estimates, 1);
    assert.equal(body.pipelineValue, 5000);
    assert.equal(body.jobRevenue, 3000);
    assert.equal(body.estimateValue, 4000);
    assert.equal(body.leadBreakdown.New.count, 1);
    assert.equal(body.jobBreakdown.Scheduled.count, 1);
    assert.equal(body.estimateBreakdown.Draft.count, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('customer records are removed and the customer feature is disabled', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'Rejected Customer' })
    });

    assert.equal(createResponse.status, 410);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('leads can be edited', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Original Lead', phone: '555-0100', value: 4000 })
    });
    const created = await createResponse.json();
    const updateResponse = await fetch(`http://127.0.0.1:${port}/api/leads/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Updated Lead', status: 'Qualified', value: 6500 })
    });
    const updated = await updateResponse.json();

    assert.equal(updateResponse.status, 200);
    assert.equal(updated.customer, 'Updated Lead');
    assert.equal(updated.status, 'Qualified');
    assert.equal(updated.value, 6500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('jobs can be edited', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Original Job', type: 'Roof', value: 4000, address: '123 Main St', scope: 'Replace shingles' })
    });
    const created = await createResponse.json();
    const updateResponse = await fetch(`http://127.0.0.1:${port}/api/jobs/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Updated Job', status: 'Completed', value: 6500, crew: 'Team B' })
    });
    const updated = await updateResponse.json();

    assert.equal(updateResponse.status, 200);
    assert.equal(updated.customer, 'Updated Job');
    assert.equal(updated.status, 'Completed');
    assert.equal(updated.value, 6500);
    assert.equal(updated.crew, 'Team B');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('estimates can be edited and recalculate totals', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await login(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Original Estimate', project: 'Roof', lineItems: [{ description: 'Shingles', quantity: 1, unitPrice: 400 }] })
    });
    const created = await createResponse.json();
    const updateResponse = await fetch(`http://127.0.0.1:${port}/api/estimates/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Updated Estimate', lineItems: [{ description: 'Premium shingles', quantity: 2, unitPrice: 600 }], taxRate: 5 })
    });
    const updated = await updateResponse.json();

    assert.equal(updateResponse.status, 200);
    assert.equal(updated.customer, 'Updated Estimate');
    assert.equal(updated.subtotal, 1200);
    assert.equal(updated.tax, 60);
    assert.equal(updated.total, 1260);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('viewer accounts can read but cannot write', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await loginAsViewer(port);
    const meResponse = await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { Cookie: cookie } });
    const me = await meResponse.json();
    const readResponse = await fetch(`http://127.0.0.1:${port}/api/leads`, { headers: { Cookie: cookie } });
    const writeResponse = await fetch(`http://127.0.0.1:${port}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Blocked Lead' })
    });

    assert.equal(me.role, 'viewer');
    assert.equal(readResponse.status, 200);
    assert.equal(writeResponse.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Anton has administrator privileges', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await loginAsAnton(port);
    const meResponse = await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { Cookie: cookie } });
    const me = await meResponse.json();
    const writeResponse = await fetch(`http://127.0.0.1:${port}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Anton Lead' })
    });

    assert.equal(me.username, 'Anton');
    assert.equal(me.role, 'administrator');
    assert.equal(writeResponse.status, 201);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('reports include the user activity audit trail', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await loginAsAnton(port);
    const response = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Audit Customer', project: 'Audit Estimate', lineItems: [{ description: 'Work', quantity: 1, unitPrice: 100 }] })
    });
    assert.equal(response.status, 201);

    const reportResponse = await fetch(`http://127.0.0.1:${port}/api/reports`, { headers: { Cookie: cookie } });
    const report = await reportResponse.json();
    const event = report.activity.find((item) => item.recordType === 'estimate' && item.recordName === 'Audit Estimate');

    assert.ok(event);
    assert.equal(event.username, 'Anton');
    assert.equal(event.action, 'created');
    assert.equal(report.userActivity.Anton, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('estimates can be converted into jobs', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await loginAsAnton(port);
    const estimateResponse = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        customer: 'Workflow Customer',
        project: 'Roof replacement',
        scope: 'Full replacement',
        lineItems: [{ description: 'Architectural shingles', quantity: 1, unitPrice: 7500 }]
      })
    });
    const estimate = await estimateResponse.json();
    const conversionResponse = await fetch(`http://127.0.0.1:${port}/api/estimates/${estimate.id}/convert-to-job`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ address: '123 Main St', crew: 'Team A' })
    });
    const job = await conversionResponse.json();

    assert.equal(conversionResponse.status, 201);
    assert.equal(job.customer, 'Workflow Customer');
    assert.equal(job.type, 'Roof replacement');
    assert.equal(job.scope, 'Full replacement');
    assert.equal(job.value, 7500);
    assert.equal(job.estimateId, estimate.id);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('jobs can be deleted by administrators', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await loginAsAnton(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Delete Me', type: 'Roof', value: 1000 })
    });
    const job = await createResponse.json();
    const deleteResponse = await fetch(`http://127.0.0.1:${port}/api/jobs/${job.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie }
    });
    const jobsResponse = await fetch(`http://127.0.0.1:${port}/api/jobs`, { headers: { Cookie: cookie } });
    const jobs = await jobsResponse.json();

    assert.equal(deleteResponse.status, 200);
    assert.equal(jobs.some((item) => item.id === job.id), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('estimates can be deleted by administrators', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await loginAsAnton(port);
    const estimateResponse = await fetch(`http://127.0.0.1:${port}/api/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Delete Estimate', project: 'Delete Estimate', lineItems: [{ description: 'Work', quantity: 1, unitPrice: 100 }] })
    });
    const estimate = await estimateResponse.json();
    const estimateDelete = await fetch(`http://127.0.0.1:${port}/api/estimates/${estimate.id}`, { method: 'DELETE', headers: { Cookie: cookie } });

    assert.equal(estimateDelete.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('leads can be deleted by administrators', async () => {
  const app = createApp({ persistFile: ':memory:' });
  const server = app.listen(0);

  try {
    const port = server.address().port;
    const cookie = await loginAsAnton(port);
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ customer: 'Delete Lead', value: 1000 })
    });
    const lead = await createResponse.json();
    const deleteResponse = await fetch(`http://127.0.0.1:${port}/api/leads/${lead.id}`, { method: 'DELETE', headers: { Cookie: cookie } });

    assert.equal(deleteResponse.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
