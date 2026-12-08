const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const multer = require('multer');
const { PDFDocument: PdfLibDocument } = require('pdf-lib');
const PDFDocument = require('pdfkit');
const jwt = require('jsonwebtoken');

const defaultState = {
  leads: [],
  jobs: [],
  estimates: [],
  contracts: [],
  contingencies: [],
  customers: [],
  auditLog: []
};

function getOverview(state) {
  const totalLeads = state.leads.length;
  const totalJobsValue = state.jobs.reduce((sum, job) => sum + Number(job.value || 0), 0);
  const bookedJobs = state.jobs.length;
  const followUpsDue = state.leads.filter((lead) => !['closed', 'completed'].includes((lead.status || '').toLowerCase())).length;

  return {
    totalLeads,
    bookedJobs,
    revenueThisMonth: totalJobsValue,
    followUpsDue,
    avgJobValue: bookedJobs ? Math.round(totalJobsValue / bookedJobs) : 0,
    winRate: totalLeads ? Math.round((bookedJobs / totalLeads) * 100) : 0
  };
}

function isWithinDateRange(record, from, to) {
  if (!from && !to) return true;
  const recordDate = new Date(record.createdAt || 0);
  if (Number.isNaN(recordDate.getTime())) return false;

  if (from && recordDate < new Date(`${from}T00:00:00`)) return false;
  if (to && recordDate > new Date(`${to}T23:59:59.999`)) return false;
  return true;
}

function getReport(state, from, to) {
  const leads = state.leads.filter((lead) => isWithinDateRange(lead, from, to));
  const jobs = state.jobs.filter((job) => isWithinDateRange(job, from, to));
  const estimates = state.estimates.filter((estimate) => isWithinDateRange(estimate, from, to));
  const customers = state.customers.filter((customer) => isWithinDateRange(customer, from, to));
  const jobRevenue = jobs.reduce((sum, job) => sum + Number(job.value || 0), 0);
  const estimateValue = estimates.reduce((sum, estimate) => sum + Number(estimate.total || 0), 0);
  const activity = state.auditLog.filter((event) => isWithinDateRange(event, from, to));
  const userActivity = activity.reduce((counts, event) => {
    counts[event.username] = (counts[event.username] || 0) + 1;
    return counts;
  }, {});
  const groupByStatus = (records) => records.reduce((groups, record) => {
    const status = record.status || 'Unassigned';
    if (!groups[status]) groups[status] = { count: 0, value: 0 };
    groups[status].count += 1;
    groups[status].value += Number(record.value || record.total || 0);
    return groups;
  }, {});

  return {
    from: from || null,
    to: to || null,
    leads: leads.length,
    jobs: jobs.length,
    estimates: estimates.length,
    customers: customers.length,
    jobRevenue,
    estimateValue,
    pipelineValue: leads.reduce((sum, lead) => sum + Number(lead.value || 0), 0),
    winRate: leads.length ? Math.round((jobs.length / leads.length) * 100) : 0,
    leadBreakdown: groupByStatus(leads),
    jobBreakdown: groupByStatus(jobs),
    estimateBreakdown: groupByStatus(estimates),
    activity,
    userActivity
  };
}

function addAuditEvent(state, user, action, recordType, record) {
  const recordName = recordType === 'estimate'
    ? (record.project || record.customer || String(record.id))
    : (record.name || record.customer || record.type || String(record.id));

  state.auditLog.unshift({
    id: Date.now() + Math.random(),
    createdAt: new Date().toISOString(),
    username: user.username,
    role: user.role,
    action,
    recordType,
    recordId: record.id,
    recordName
  });
}

function loadState(filePath) {
  if (filePath === ':memory:') {
    return JSON.parse(JSON.stringify(defaultState));
  }

  if (!fs.existsSync(filePath)) {
    return JSON.parse(JSON.stringify(defaultState));
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      leads: Array.isArray(parsed.leads) ? parsed.leads : defaultState.leads,
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : defaultState.jobs,
      estimates: Array.isArray(parsed.estimates) ? parsed.estimates : defaultState.estimates,
      contracts: Array.isArray(parsed.contracts) ? parsed.contracts : defaultState.contracts,
      contingencies: Array.isArray(parsed.contingencies) ? parsed.contingencies : defaultState.contingencies,
      customers: Array.isArray(parsed.customers) ? parsed.customers : defaultState.customers,
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : defaultState.auditLog
    };
  } catch (error) {
    return JSON.parse(JSON.stringify(defaultState));
  }
}

function saveState(filePath, state) {
  if (filePath === ':memory:') {
    return;
  }

  fs.writeFileSync(filePath, JSON.stringify(state, null, 2));
}

function createStorage(persistFile, state) {
  if (persistFile === ':memory:' || !process.env.DATABASE_URL) {
    const localState = loadState(persistFile);
    Object.keys(state).forEach((collection) => {
      state[collection].push(...localState[collection]);
    });
    return {
      ready: Promise.resolve(),
      save: () => saveState(persistFile, state),
      close: async () => {}
    };
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false }
  });

  const ready = (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS crm_records (
        collection TEXT NOT NULL,
        record_id TEXT NOT NULL,
        data JSONB NOT NULL,
        PRIMARY KEY (collection, record_id)
      )
    `);

    const count = await pool.query('SELECT COUNT(*)::int AS count FROM crm_records');
    if (count.rows[0].count === 0) {
      const fileState = loadState(persistFile);
      if (Object.values(fileState).some((records) => records.length)) {
        await savePostgresState(pool, fileState);
      }
    }

    const result = await pool.query('SELECT collection, data FROM crm_records');
    const loaded = JSON.parse(JSON.stringify(defaultState));
    result.rows.forEach(({ collection, data }) => loaded[collection].push(data));
    Object.keys(loaded).forEach((collection) => {
      state[collection].splice(0, state[collection].length, ...loaded[collection]);
    });
  })();

  return {
    ready,
    save: () => savePostgresState(pool, state),
    close: () => pool.end()
  };
}

async function savePostgresState(pool, state) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM crm_records');
    for (const [collection, records] of Object.entries(state)) {
      for (const record of records) {
        await client.query(
          'INSERT INTO crm_records (collection, record_id, data) VALUES ($1, $2, $3)',
          [collection, String(record.id), record]
        );
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function calculateEstimateTotals(subtotal, discount, taxRate) {
  const cleanedDiscount = Math.max(0, Number(discount) || 0);
  const cleanedTaxRate = Math.max(0, Number(taxRate) || 0);
  const taxableAmount = Math.max(0, subtotal - cleanedDiscount);
  const tax = taxableAmount * (cleanedTaxRate / 100);
  const total = taxableAmount + tax;

  return {
    discount: cleanedDiscount,
    taxRate: cleanedTaxRate,
    taxableAmount,
    tax,
    total
  };
}

function buildEstimate(body, existing = {}) {
  const lineItems = Array.isArray(body.lineItems)
    ? body.lineItems
        .map((item) => {
          const quantity = Math.max(0, Number(item.quantity) || 0);
          const unitPrice = Math.max(0, Number(item.unitPrice) || 0);
          const category = String(item.category || 'General').trim() || 'General';
          const materialCost = Math.max(0, Number(item.materialCost ?? (category.toLowerCase().includes('material') ? quantity * unitPrice : 0)) || 0);
          const laborCost = Math.max(0, Number(item.laborCost ?? (category.toLowerCase().includes('labor') ? quantity * unitPrice : 0)) || 0);
          const lineTotal = quantity * unitPrice;

          return {
            category,
            description: String(item.description || '').trim(),
            quantity,
            unitPrice,
            materialCost,
            laborCost,
            notes: String(item.notes || '').trim(),
            lineTotal
          };
        })
        .filter((item) => item.description)
    : [];

  const subtotal = lineItems.reduce((sum, item) => sum + item.lineTotal, 0);
  const materials = lineItems.reduce((sum, item) => sum + (item.materialCost || 0), 0);
  const labor = lineItems.reduce((sum, item) => sum + (item.laborCost || 0), 0);
  const { discount, taxRate, taxableAmount, tax, total } = calculateEstimateTotals(subtotal, body.discount, body.taxRate);

  return {
    id: existing.id || Date.now(),
    createdAt: existing.createdAt || body.createdAt || new Date().toISOString(),
    customer: body.customer || 'New customer',
    phone: body.phone || '',
    email: body.email || '',
    project: body.project || 'Roof proposal',
    docNo: body.docNo || '',
    coClient: body.coClient || '',
    mailingAddress: body.mailingAddress || '',
    repName: body.repName || '',
    repPhone: body.repPhone || '',
    repEmail: body.repEmail || '',
    repLicense: body.repLicense || '',
    propertyAddress: body.propertyAddress || '',
    roofType: body.roofType || '',
    roofArea: Math.max(0, Number(body.roofArea) || 0),
    roofPitch: body.roofPitch || '',
    existingLayers: Math.max(0, Number(body.existingLayers) || 0),
    stories: Math.max(0, Number(body.stories) || 0),
    warranty: body.warranty || '',
    scope: body.scope || '',
    materialsSelections: body.materialsSelections || '',
    allowances: body.allowances || '',
    ownerItems: body.ownerItems || '',
    exclusions: body.exclusions || '',
    options: body.options || '',
    startDate: body.startDate || '',
    endDate: body.endDate || '',
    duration: body.duration || '',
    scheduleNotes: body.scheduleNotes || '',
    permitTerms: body.permitTerms || '',
    paymentTerms: body.paymentTerms || '',
    deposit: Math.max(0, Number(body.deposit) || 0),
    progressPayment: Math.max(0, Number(body.progressPayment) || 0),
    progressTrigger: body.progressTrigger || '',
    finalPayment: Math.max(0, Number(body.finalPayment) || 0),
    finalTrigger: body.finalTrigger || '',
    warrantyYears: Math.max(0, Number(body.warrantyYears) || 0),
    estimateNotes: body.estimateNotes || '',
    validUntil: body.validUntil || '',
    notes: body.notes || '',
    lineItems,
    subtotal,
    discount,
    taxRate,
    tax,
    total,
    status: body.status || 'Draft',
    estimateSummary: {
      materials,
      labor,
      subtotal,
      discount,
      taxableAmount,
      tax,
      total
    }
  };
}

// Reads CRM_USERS as JSON (e.g. [{"username":"jane","password":"...","role":"administrator"}])
// or falls back to the individual CRM_* env vars for backward compatibility.
function loadUsers() {
  if (process.env.CRM_USERS) {
    try {
      const parsed = JSON.parse(process.env.CRM_USERS);
      if (Array.isArray(parsed) && parsed.length) {
        return parsed
          .filter((user) => user.username && user.password)
          .map((user) => ({
            username: user.username,
            password: user.password,
            role: user.role === 'viewer' ? 'viewer' : 'administrator'
          }));
      }
    } catch (error) {
      console.error('Invalid CRM_USERS JSON, falling back to default users:', error.message);
    }
  }

  return [
    { username: process.env.CRM_USERNAME || 'admin', password: process.env.CRM_PASSWORD || 'the password', role: 'administrator' },
    { username: 'Anton', password: process.env.CRM_ANTON_PASSWORD || '423martin', role: 'administrator' },
    { username: 'Royel', password: process.env.CRM_ROYEL_PASSWORD || 'withcheese', role: 'administrator' },
    { username: 'Dewey', password: process.env.CRM_DEWEY_PASSWORD || 'thelastchild', role: 'administrator' },
    { username: 'Nate', password: process.env.CRM_NATE_PASSWORD || 'marketman', role: 'administrator' },
    { username: 'Jon', password: process.env.CRM_JON_PASSWORD || 'greenthumb', role: 'administrator' },
    { username: process.env.CRM_VIEWER_USERNAME || 'viewer', password: process.env.CRM_VIEWER_PASSWORD || 'view only', role: 'viewer' }
  ];
}

const LEAD_PIPELINE_STAGES = [
  'New Lead',
  'Followed Up by Nate',
  'Unqualified',
  'Inspection Scheduled',
  'Inspection Complete',
  'Estimate Sent',
  'Estimate is Needed',
  'Estimate Follow-Up Needed',
  'Estimate Follow-Up Complete',
  'Insurance Inspection Needed',
  'Insurance Inspection Follow-Up Needed',
  'Lost',
  'Won'
];

function normalizeLeadStage(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return LEAD_PIPELINE_STAGES.find((stage) => stage.toLowerCase() === normalized) || 'New Lead';
}

function normalizeAssignedUsers(value, users) {
  const configuredUsers = new Map(users.map((user) => [user.username.trim().toLowerCase(), user.username.trim()]));
  const requestedUsers = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return [...new Set(requestedUsers
    .filter((username) => typeof username === 'string')
    .map((username) => configuredUsers.get(username.trim().toLowerCase()))
    .filter(Boolean))];
}

function createContractPdfBuffer(contract) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 40 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text('MCR Maryland Home Improvement Contract', { align: 'center' });
    doc.moveDown(0.4);
    doc.fontSize(9).text(`Contract ${contract.docNo}  |  Date ${contract.createdAt ? new Date(contract.createdAt).toLocaleDateString() : ''}  |  Estimate ${contract.estimateId}`);
    doc.moveDown();

    doc.fontSize(10).text(`Customer: ${contract.customer || 'N/A'}`);
    doc.text(`Additional owner: ${contract.coClient || 'N/A'}`);
    doc.text(`Project address: ${contract.propertyAddress || 'N/A'}`);
    doc.text(`Mailing address: ${contract.mailingAddress || 'N/A'}`);
    doc.text(`Phone: ${contract.phone || 'N/A'}  Email: ${contract.email || 'N/A'}`);
    doc.moveDown();

    doc.fontSize(14).text('Included Scope and Contract Price');
    doc.moveDown(0.3);
    (contract.lineItems || []).forEach((item, index) => {
      doc.fontSize(10).text(`${index + 1}. ${item.description || 'Work item'} - Qty ${item.quantity || 0} - $${Number(item.lineTotal ?? (item.quantity || 0) * (item.unitPrice || 0)).toFixed(2)}`);
    });
    doc.moveDown();

    doc.fontSize(12).text(`Subtotal: $${Number(contract.subtotal || 0).toFixed(2)}`, { align: 'right' });
    doc.text(`Discount: $${Number(contract.discount || 0).toFixed(2)}`, { align: 'right' });
    doc.text(`Tax: $${Number(contract.tax || 0).toFixed(2)}`, { align: 'right' });
    doc.moveDown(0.2);
    doc.fontSize(14).text(`Total Contract Price: $${Number(contract.total || 0).toFixed(2)}`, { align: 'right' });
    doc.moveDown();

    doc.fontSize(12).text('Materials and Limits');
    doc.fontSize(10).text(`Allowances: ${contract.allowances || 'None stated'}\nOwner supplied items: ${contract.ownerItems || 'None stated'}\nExcluded work: ${contract.exclusions || 'None stated'}`);
    doc.moveDown();

    doc.fontSize(12).text('Project Schedule and Payments');
    doc.fontSize(10).text(`Start: ${contract.startDate || 'To be scheduled'}\nCompletion: ${contract.endDate || 'To be scheduled'}\nDuration: ${contract.duration || 'To be determined'}\nPermit responsibility and fees: ${contract.permitTerms || 'As stated in the signed contract'}`);
    doc.moveDown();

    doc.fontSize(10).text(`Initial deposit: $${Number(contract.deposit || 0).toFixed(2)} - due only after both parties sign.`);
    doc.text(`Progress payment: $${Number(contract.progressPayment || 0).toFixed(2)} - ${contract.progressTrigger || 'At agreed progress milestone'}`);
    doc.text(`Final payment: $${Number(contract.finalPayment || 0).toFixed(2)} - ${contract.finalTrigger || 'At completion and final walkthrough'}`);
    doc.moveDown();

    doc.fontSize(12).text('Warranty and Agreement');
    doc.fontSize(10).text(`MCR workmanship warranty: ${Number(contract.warrantyYears || 0)} years for covered MCR installation defects, subject to the signed contract.\n\nBy signing, the parties approve the work, total contract price, payment schedule, dates, listed documents and terms of this contract.`);

    doc.addPage();
    doc.fontSize(14).text('Customer Signature Page', { align: 'center' });
    doc.moveDown(2);
    doc.fontSize(11).text('Customer signature:');
    doc.moveDown(4);
    doc.text('Customer printed name:');
    doc.moveDown(2);
    doc.text('Date signed:');

    doc.end();
  });
}

async function createContingencyPdfBuffer(contingency) {
  const templatePath = path.join(__dirname, 'public', 'MCR_Insurance_Roofing_Contingency_Form.pdf');
  const templateBytes = fs.readFileSync(templatePath);
  const pdf = await PdfLibDocument.load(templateBytes);
  const form = pdf.getForm();

  const textFields = {
    owner_names: contingency.ownerNames,
    agreement_date: contingency.agreementDate,
    property_address: contingency.propertyAddress,
    city: contingency.city,
    state: contingency.state,
    zip: contingency.zip,
    inspection_date: contingency.inspectionDate,
    owner_phone: contingency.ownerPhone,
    owner_email: contingency.ownerEmail,
    insurance_carrier: contingency.insuranceCarrier,
    storm_loss_date: contingency.stormLossDate,
    claim_number: contingency.claimNumber,
    policy_number: contingency.policyNumber,
    representative_name: contingency.representativeName,
    representative_license: contingency.representativeLicense,
    representative_phone: contingency.representativePhone,
    representative_email: contingency.representativeEmail,
    damage_location_notes: contingency.damageLocationNotes,
    signature_date_1: contingency.owner1SignatureDate,
    signature_date_2: contingency.owner2SignatureDate,
    signature_date_3: contingency.representativeSignatureDate
  };

  Object.entries(textFields).forEach(([name, value]) => {
    try { form.getTextField(name).setText(String(value || '')); } catch (_) {}
  });

  const checkboxFields = {
    slope_front: contingency.slopeFront,
    slope_rear: contingency.slopeRear,
    slope_left: contingency.slopeLeft,
    slope_right: contingency.slopeRight,
    slope_all: contingency.slopeAll,
    area_main_roof: contingency.areaMainRoof,
    area_garage: contingency.areaGarage,
    area_addition: contingency.areaAddition,
    area_shed: contingency.areaShed,
    area_interior: contingency.areaInterior
  };

  Object.entries(checkboxFields).forEach(([name, checked]) => {
    try {
      const field = form.getCheckBox(name);
      if (checked) field.check(); else field.uncheck();
    } catch (_) {}
  });

  const page = pdf.getPages()[0];
  const font = await pdf.embedFont(require('pdf-lib').StandardFonts.Helvetica);
  const overlay = {
    owner_names: [102, 620, 17], agreement_date: [472, 620, 17],
    property_address: [112, 597, 17], city: [60, 574, 17], state: [307, 574, 17], zip: [385, 574, 17],
    inspection_date: [524, 574, 17], owner_phone: [69, 551, 17], owner_email: [274, 551, 17],
    insurance_carrier: [112, 506, 17], storm_loss_date: [488, 506, 17], claim_number: [100, 483, 17],
    policy_number: [383, 483, 17], representative_name: [125, 460, 17], representative_license: [480, 460, 17],
    representative_phone: [89, 437, 17], representative_email: [332, 437, 17], damage_location_notes: [175, 360, 17]
  };
  Object.entries(overlay).forEach(([name, [x, y, maxWidth]]) => {
    const value = textFields[name];
    if (!value) return;
    page.drawText(String(value).slice(0, 70), { x, y, size: 8.5, font, maxWidth });
  });

  const checkboxOverlay = {
    slope_front: [113, 398], slope_rear: [199, 398], slope_left: [285, 398], slope_right: [371, 398], slope_all: [457, 398],
    area_main_roof: [113, 381], area_garage: [199, 381], area_addition: [285, 381], area_shed: [371, 381], area_interior: [457, 381]
  };
  Object.entries(checkboxOverlay).forEach(([name, [x, y]]) => {
    if (checkboxFields[name]) page.drawText('X', { x: x + 1, y: y + 1, size: 7, font });
  });

  const filledBytes = await pdf.save({ useObjectStreams: false });
  return Buffer.from(filledBytes);
}

function getPrivateKey() {
  if (process.env.DOCUSIGN_PRIVATE_KEY) return process.env.DOCUSIGN_PRIVATE_KEY.replace(/\\n/g, '\n');
  const keyPath = process.env.DOCUSIGN_PRIVATE_KEY_PATH;
  if (!keyPath) return null;
  const resolved = path.isAbsolute(keyPath) ? keyPath : path.join(__dirname, keyPath);
  if (!fs.existsSync(resolved)) return null;
  return fs.readFileSync(resolved, 'utf8');
}

async function getDocuSignAccessToken() {
  const integrationKey = process.env.DOCUSIGN_INTEGRATION_KEY;
  const userId = process.env.DOCUSIGN_USER_ID;
  const authBase = (process.env.DOCUSIGN_AUTH_BASE || 'https://account-d.docusign.com').replace(/\/$/, '');
  const privateKey = getPrivateKey();

  if (!integrationKey || !userId || !privateKey) {
    throw new Error('DocuSign configuration missing. Set DOCUSIGN_INTEGRATION_KEY, DOCUSIGN_USER_ID, and DOCUSIGN_PRIVATE_KEY_PATH or DOCUSIGN_PRIVATE_KEY.');
  }

  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign({
    iss: integrationKey,
    sub: userId,
    aud: authBase.replace(/^https?:\/\//, ''),
    iat: now,
    exp: now + 3600,
    scope: 'signature impersonation'
  }, privateKey, { algorithm: 'RS256' });

  const tokenResponse = await fetch(`${authBase}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  const tokenText = await tokenResponse.text();
  let tokenData = {};
  try { tokenData = JSON.parse(tokenText); } catch (_) {}
  if (!tokenResponse.ok) throw new Error(tokenData.error_description || tokenData.error || tokenText || 'DocuSign JWT authentication failed');

  const userInfoResponse = await fetch(`${authBase}/oauth/userinfo`, {
    headers: { Authorization: `Bearer ${tokenData.access_token}` }
  });
  const userInfoText = await userInfoResponse.text();
  let userInfo = {};
  try { userInfo = JSON.parse(userInfoText); } catch (_) {}
  if (!userInfoResponse.ok) throw new Error(userInfoText || 'Unable to retrieve DocuSign account information');

  const account = userInfo.accounts?.find((item) => item.is_default) || userInfo.accounts?.[0];
  if (!account) throw new Error('DocuSign account information is missing');

  return {
    accessToken: tokenData.access_token,
    accountId: process.env.DOCUSIGN_ACCOUNT_ID || account.account_id,
    baseUri: account.base_uri
  };
}

function matchesApiKey(candidate, configured) {
  if (!candidate || !configured) return false;
  const candidateBuffer = Buffer.from(candidate);
  const configuredBuffer = Buffer.from(configured);
  return candidateBuffer.length === configuredBuffer.length && crypto.timingSafeEqual(candidateBuffer, configuredBuffer);
}

function createApp(options = {}) {
  const persistFile = options.persistFile || path.join(__dirname, 'crm-data.json');
  const apiKey = options.apiKey || process.env.CRM_API_KEY || '';
  const app = express();
  const state = JSON.parse(JSON.stringify(defaultState));
  const storage = createStorage(persistFile, state);
  app.locals.ready = storage.ready;
  const contractUploadDir = path.join(__dirname, 'uploads', 'contracts');
  fs.mkdirSync(contractUploadDir, { recursive: true });
  app.use('/uploads/contracts', express.static(contractUploadDir));

  const contractUpload = multer({
    dest: contractUploadDir,
    limits: { fileSize: 15 * 1024 * 1024 },
    fileFilter: (_req, file, callback) => {
      callback(null, /^image\/(jpeg|png|gif|webp)$/.test(file.mimetype));
    }
  });

  if (options.clearCustomers) {
    app.locals.ready = storage.ready.then(async () => {
      state.customers.splice(0, state.customers.length);
      await storage.save();
    });
  }
  app.locals.closeStorage = storage.close;
  const sessions = new Set();
  const users = loadUsers();

  app.use(cors());
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public')));

  app.post('/api/auth/login', (req, res) => {
    const match = users.find((user) => user.username === req.body.username && user.password === req.body.password);
    if (!match) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    sessions.add({ token, username: match.username, role: match.role });
    res.setHeader('Set-Cookie', `crm_session=${token}; HttpOnly; SameSite=Strict; Path=/`);
    return res.json({ username: match.username, role: match.role });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = (req.headers.cookie || '').match(/(?:^|; )crm_session=([^;]+)/)?.[1];
    if (token) {
      const session = [...sessions].find((item) => item.token === token);
      if (session) sessions.delete(session);
    }
    res.setHeader('Set-Cookie', 'crm_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    res.status(204).end();
  });

  app.get('/api/auth/me', (req, res) => {
    const token = (req.headers.cookie || '').match(/(?:^|; )crm_session=([^;]+)/)?.[1];
    const session = [...sessions].find((item) => item.token === token);
    if (!session) return res.status(401).json({ authenticated: false });
    res.json({ authenticated: true, username: session.username, role: session.role });
  });

  app.use('/api', (req, res, next) => {
    if (req.path.startsWith('/auth/')) return next();
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : '';
    const suppliedApiKey = req.headers['x-api-key'] || bearer;
    if (matchesApiKey(suppliedApiKey, apiKey)) {
      req.user = { username: 'integration', role: 'administrator', authMethod: 'api-key' };
      return next();
    }

    const token = (req.headers.cookie || '').match(/(?:^|; )crm_session=([^;]+)/)?.[1];
    const session = [...sessions].find((item) => item.token === token);
    if (!session) return res.status(401).json({ error: 'Authentication required' });
    req.user = session;
    next();
  });

  app.use('/api', async (req, res, next) => {
    if (req.path.startsWith('/auth/')) return next();
    try {
      await app.locals.ready;
      next();
    } catch (error) {
      console.error('Database initialization failed', error);
      res.status(503).json({ error: 'Database unavailable' });
    }
  });

  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/auth/')) return next();
    if (req.user.role !== 'administrator') return res.status(403).json({ error: 'Administrator privileges required' });
    next();
  });

  app.get('/api/overview', (req, res) => {
    res.json(getOverview(state));
  });

  app.get('/api/leads', (req, res) => {
    res.json(state.leads);
  });

  app.get('/api/jobs', (req, res) => {
    res.json(state.jobs);
  });

  app.get('/api/estimates', (req, res) => {
    res.json(state.estimates);
  });

  app.get('/api/users', (req, res) => {
    res.json(users.map(({ username, role }) => ({ username, role })));
  });


  app.all('/api/customers', (req, res) => {
    res.status(410).json({ error: 'Customers database has been removed' });
  });

  app.all('/api/customers/*', (req, res) => {
    res.status(410).json({ error: 'Customers database has been removed' });
  });

  app.get('/api/reports', (req, res) => {
    res.json(getReport(state, req.query.from, req.query.to));
  });

  app.post('/api/leads', async (req, res) => {
    const lead = {
      id: Date.now(),
      createdAt: req.body.createdAt || new Date().toISOString(),
      customer: req.body.customer || 'New lead',
      phone: req.body.phone || '(210) 555-0000',
      email: req.body.email || '',
      address: req.body.address || '',
      city: req.body.city || '',
      state: req.body.state || '',
      zip: req.body.zip || '',
      source: req.body.source || 'Website',
      sourceMonth: req.body.sourceMonth || '',
      assignee: req.body.assignee || '',
      projectType: req.body.projectType || '',
      roofType: req.body.roofType || '',
      roofSize: req.body.roofSize || '',
      roofPitch: req.body.roofPitch || '',
      followUpDate: req.body.followUpDate || '',
      nextActionDate: req.body.nextActionDate || '',
      notes: req.body.notes || '',
      value: Number(req.body.value || 0),
      status: req.body.status || 'New',
      nextAction: req.body.nextAction || 'Follow up',
      stage: normalizeLeadStage(req.body.stage)
    };

    state.leads.unshift(lead);
    addAuditEvent(state, req.user, 'created', 'lead', lead);
    await storage.save();
    res.status(201).json(lead);
  });

  app.put('/api/leads/:id', async (req, res) => {
    const lead = state.leads.find((item) => String(item.id) === req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    Object.assign(lead, {
      customer: req.body.customer || lead.customer,
      phone: req.body.phone || '',
      email: req.body.email || '',
      address: req.body.address || '',
      city: req.body.city || '',
      state: req.body.state || '',
      zip: req.body.zip || '',
      source: req.body.source || '',
      sourceMonth: req.body.sourceMonth || '',
      assignee: req.body.assignee || '',
      projectType: req.body.projectType || '',
      roofType: req.body.roofType || '',
      roofSize: req.body.roofSize || '',
      roofPitch: req.body.roofPitch || '',
      followUpDate: req.body.followUpDate || '',
      nextActionDate: req.body.nextActionDate || '',
      notes: req.body.notes || '',
      value: Number(req.body.value || 0),
      status: req.body.status || 'New',
      nextAction: req.body.nextAction || 'Follow up',
      stage: normalizeLeadStage(req.body.stage || lead.stage)
    });
    addAuditEvent(state, req.user, 'updated', 'lead', lead);
    await storage.save();
    res.json(lead);
  });

  app.delete('/api/leads/:id', async (req, res) => {
    const index = state.leads.findIndex((item) => String(item.id) === req.params.id);
    if (index === -1) return res.status(404).json({ error: 'Lead not found' });

    const [lead] = state.leads.splice(index, 1);
    addAuditEvent(state, req.user, 'deleted', 'lead', lead);
    await storage.save();
    res.json({ deleted: true, id: lead.id });
  });

  app.post('/api/jobs', async (req, res) => {
    const job = {
      id: Date.now(),
      createdAt: req.body.createdAt || new Date().toISOString(),
      customer: req.body.customer || 'New job',
      phone: req.body.phone || '',
      email: req.body.email || '',
      address: req.body.address || '',
      type: req.body.type || 'Roofing job',
      scope: req.body.scope || '',
      materials: req.body.materials || '',
      value: Number(req.body.value || 0),
      status: req.body.status || 'Scheduled',
      crew: req.body.crew || 'Crew A',
      nextMilestone: req.body.nextMilestone || 'Site review',
      scheduledDate: req.body.scheduledDate || '',
      completionDate: req.body.completionDate || '',
      notes: req.body.notes || ''
    };

    state.jobs.unshift(job);
    addAuditEvent(state, req.user, 'created', 'job', job);
    await storage.save();
    res.status(201).json(job);
  });

  app.post('/api/estimates/:id/convert-to-job', async (req, res) => {
    const estimate = state.estimates.find((item) => String(item.id) === req.params.id);
    if (!estimate) return res.status(404).json({ error: 'Estimate not found' });

    const job = {
      id: Date.now(),
      createdAt: new Date().toISOString(),
      estimateId: estimate.id,
      customer: estimate.customer,
      phone: estimate.phone || '',
      email: estimate.email || '',
      address: req.body.address || '',
      type: req.body.type || estimate.project,
      scope: estimate.scope || '',
      materials: req.body.materials || estimate.lineItems.map((item) => item.description).join(', '),
      value: Number(estimate.total || 0),
      status: 'Scheduled',
      crew: req.body.crew || 'Crew A',
      nextMilestone: req.body.nextMilestone || 'Schedule site work',
      scheduledDate: req.body.scheduledDate || '',
      completionDate: '',
      notes: req.body.notes || estimate.notes || ''
    };

    state.jobs.unshift(job);
    addAuditEvent(state, req.user, 'converted estimate to job', 'job', job);
    await storage.save();
    res.status(201).json(job);
  });

  app.put('/api/jobs/:id', async (req, res) => {
    const job = state.jobs.find((item) => String(item.id) === req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    Object.assign(job, {
      customer: req.body.customer || job.customer,
      phone: req.body.phone || '',
      email: req.body.email || '',
      address: req.body.address || '',
      type: req.body.type || 'Roofing job',
      scope: req.body.scope || '',
      materials: req.body.materials || '',
      value: Number(req.body.value || 0),
      status: req.body.status || 'Scheduled',
      crew: req.body.crew || 'Crew A',
      nextMilestone: req.body.nextMilestone || 'Site review',
      scheduledDate: req.body.scheduledDate || '',
      completionDate: req.body.completionDate || '',
      notes: req.body.notes || ''
    });
    addAuditEvent(state, req.user, 'updated', 'job', job);
    await storage.save();
    res.json(job);
  });

  app.delete('/api/jobs/:id', async (req, res) => {
    const index = state.jobs.findIndex((item) => String(item.id) === req.params.id);
    if (index === -1) return res.status(404).json({ error: 'Job not found' });

    const [job] = state.jobs.splice(index, 1);
    addAuditEvent(state, req.user, 'deleted', 'job', job);
    await storage.save();
    res.json({ deleted: true, id: job.id });
  });

  app.post('/api/contracts/:id/refresh-docusign', async (req, res) => {
    const contract = state.contracts.find((item) => String(item.id) === req.params.id);
    if (!contract || !contract.docusignEnvelopeId) return res.status(404).json({ error: 'Contract envelope not found' });
    try {
      const auth = await getDocuSignAccessToken();
      const url = `${auth.baseUri.replace(/\/$/, '')}/restapi/v2.1/accounts/${auth.accountId}/envelopes/${encodeURIComponent(contract.docusignEnvelopeId)}`;
      const response = await fetch(url, { headers: { Authorization: `Bearer ${auth.accessToken}` } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return res.status(response.status).json({ error: data.message || 'Unable to refresh envelope status' });
      contract.status = data.status === 'completed' ? 'Signed' : data.status === 'sent' ? 'Sent' : data.status || contract.status;
      contract.signatureStatus = contract.status;
      contract.updatedAt = new Date().toISOString();
      await storage.save();
      res.json(contract);
    } catch (error) {
      return res.status(500).json({ error: error.message || 'Unable to refresh envelope status' });
    }
  });

  app.post('/api/contingencies/:id/refresh-docusign', async (req, res) => {
    const contingency = state.contingencies.find((item) => String(item.id) === req.params.id);
    if (!contingency || !contingency.docusignEnvelopeId) return res.status(404).json({ error: 'Contingency envelope not found' });
    try {
      const auth = await getDocuSignAccessToken();
      const url = `${auth.baseUri.replace(/\/$/, '')}/restapi/v2.1/accounts/${auth.accountId}/envelopes/${encodeURIComponent(contingency.docusignEnvelopeId)}`;
      const response = await fetch(url, { headers: { Authorization: `Bearer ${auth.accessToken}` } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return res.status(response.status).json({ error: data.message || 'Unable to refresh envelope status' });
      contingency.status = data.status === 'completed' ? 'Signed' : data.status === 'sent' ? 'Sent' : data.status || contingency.status;
      contingency.signatureStatus = contingency.status;
      contingency.updatedAt = new Date().toISOString();
      await storage.save();
      res.json(contingency);
    } catch (error) {
      return res.status(500).json({ error: error.message || 'Unable to refresh envelope status' });
    }
  });

  app.get('/api/contracts', async (req, res) => {
    res.json(state.contracts);
  });

  app.post('/api/contracts/from-estimate/:estimateId', async (req, res) => {
    const estimate = state.estimates.find((item) => String(item.id) === req.params.estimateId);
    if (!estimate) return res.status(404).json({ error: 'Estimate not found' });

    const existing = state.contracts.find((contract) => String(contract.estimateId) === req.params.estimateId);
    if (existing) return res.json(existing);

    const contract = {
      id: Date.now(),
      createdAt: new Date().toISOString(),
      estimateId: estimate.id,
      docNo: `MCR-C-${String(Date.now()).slice(-8)}`,
      status: 'Draft',
      customer: estimate.customer || '',
      email: estimate.email || '',
      phone: estimate.phone || '',
      coClient: estimate.coClient || '',
      mailingAddress: estimate.mailingAddress || estimate.propertyAddress || '',
      propertyAddress: estimate.propertyAddress || '',
      project: estimate.project || 'Roofing project',
      scope: estimate.scope || '',
      lineItems: JSON.parse(JSON.stringify(estimate.lineItems || [])),
      subtotal: estimate.subtotal || 0,
      discount: estimate.discount || 0,
      taxRate: estimate.taxRate || 0,
      tax: estimate.tax || 0,
      total: estimate.total || 0,
      allowances: estimate.allowances || '',
      ownerItems: estimate.ownerItems || '',
      exclusions: estimate.exclusions || '',
      options: estimate.options || '',
      startDate: estimate.startDate || '',
      endDate: estimate.endDate || '',
      duration: estimate.duration || '',
      scheduleNotes: estimate.scheduleNotes || '',
      permitTerms: estimate.permitTerms || '',
      deposit: estimate.deposit || 0,
      progressPayment: estimate.progressPayment || 0,
      progressTrigger: estimate.progressTrigger || '',
      finalPayment: estimate.finalPayment || 0,
      finalTrigger: estimate.finalTrigger || '',
      warrantyYears: estimate.warrantyYears || 0,
      attachments: estimate.attachments || '',
      specialTerms: estimate.specialTerms || '',
      estimateNotes: estimate.estimateNotes || '',
      photos: [],
      signatureStatus: 'Not sent'
    };

    state.contracts.unshift(contract);
    addAuditEvent(state, req.user, 'created contract from estimate', 'contract', contract);
    await storage.save();
    res.status(201).json(contract);
  });

  app.put('/api/contracts/:id', async (req, res) => {
    const contract = state.contracts.find((item) => String(item.id) === req.params.id);
    if (!contract) return res.status(404).json({ error: 'Contract not found' });
    Object.assign(contract, req.body, { id: contract.id, estimateId: contract.estimateId, createdAt: contract.createdAt, updatedAt: new Date().toISOString() });
    addAuditEvent(state, req.user, 'updated', 'contract', contract);
    await storage.save();
    res.json(contract);
  });

  app.post('/api/contracts/:id/photos', contractUpload.single('photo'), async (req, res) => {
    const contract = state.contracts.find((item) => String(item.id) === req.params.id);
    if (!contract) return res.status(404).json({ error: 'Contract not found' });
    if (!req.file) return res.status(400).json({ error: 'A valid image file is required.' });

    const ext = path.extname(req.file.originalname || '').toLowerCase();
    const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    const destination = path.join(contractUploadDir, safeName);
    fs.renameSync(req.file.path, destination);

    const photo = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      name: req.file.originalname || safeName,
      filename: safeName,
      url: `/uploads/contracts/${safeName}`,
      mimeType: req.file.mimetype,
      size: req.file.size,
      uploadedAt: new Date().toISOString()
    };
    contract.photos = Array.isArray(contract.photos) ? contract.photos : [];
    contract.photos.unshift(photo);
    addAuditEvent(state, req.user, 'uploaded contract photo', 'contract', contract);
    await storage.save();
    res.status(201).json(photo);
  });

  app.delete('/api/contracts/:id/photos/:photoId', async (req, res) => {
    const contract = state.contracts.find((item) => String(item.id) === req.params.id);
    if (!contract) return res.status(404).json({ error: 'Contract not found' });
    const photos = Array.isArray(contract.photos) ? contract.photos : [];
    const photo = photos.find((item) => String(item.id) === req.params.photoId);
    if (!photo) return res.status(404).json({ error: 'Photo not found' });

    const filePath = path.join(contractUploadDir, photo.filename);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    contract.photos = photos.filter((item) => String(item.id) !== req.params.photoId);
    addAuditEvent(state, req.user, 'deleted contract photo', 'contract', contract);
    await storage.save();
    res.json({ deleted: true, id: photo.id });
  });

  app.post('/api/contracts/:id/send-docusign', async (req, res) => {
    const contract = state.contracts.find((item) => String(item.id) === req.params.id);
    if (!contract) return res.status(404).json({ error: 'Contract not found' });

    const signerEmail = String(req.body.signerEmail || contract.email || '').trim();
    const signerName = String(req.body.signerName || contract.customer || '').trim();
    if (!signerEmail) return res.status(400).json({ error: 'Signer email is required.' });

    try {
      const auth = await getDocuSignAccessToken();
      const pdfBuffer = await createContractPdfBuffer(contract);
      const envelope = {
        status: 'sent',
        emailSubject: `MCR contract ${contract.docNo} for signature`,
        documents: [{
          documentBase64: pdfBuffer.toString('base64'),
          name: `${contract.docNo || 'MCR-contract'}.pdf`,
          fileExtension: 'pdf',
          documentId: '1'
        }],
        recipients: {
          signers: [{
            email: signerEmail,
            name: signerName,
            recipientId: '1',
            routingOrder: '1',
            tabs: {
              signHereTabs: [{ documentId: '1', pageNumber: '2', xPosition: '140', yPosition: '130' }],
              fullNameTabs: [{ documentId: '1', pageNumber: '2', xPosition: '140', yPosition: '210' }],
              dateSignedTabs: [{ documentId: '1', pageNumber: '2', xPosition: '350', yPosition: '210' }]
            }
          }]
        }
      };

      const envelopeUrl = `${auth.baseUri.replace(/\/$/, '')}/restapi/v2.1/accounts/${auth.accountId}/envelopes`;
      const envelopeResponse = await fetch(envelopeUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(envelope)
      });
      const envelopeText = await envelopeResponse.text();
      let envelopeData = {};
      try { envelopeData = JSON.parse(envelopeText); } catch (_) {}
      if (!envelopeResponse.ok) {
        return res.status(envelopeResponse.status).json({ error: envelopeData.message || envelopeText || 'DocuSign envelope could not be created.' });
      }

      contract.status = 'Sent';
      contract.signatureStatus = 'Sent';
      contract.docusignEnvelopeId = envelopeData.envelopeId || '';
      contract.signerEmail = signerEmail;
      contract.signerName = signerName;
      contract.sentAt = new Date().toISOString();
      contract.updatedAt = new Date().toISOString();
      addAuditEvent(state, req.user, 'sent contract for signature', 'contract', contract);
      await storage.save();

      return res.status(201).json({
        envelopeId: contract.docusignEnvelopeId,
        signerEmail,
        signerName,
        status: 'Sent'
      });
    } catch (error) {
      if (String(error.message || '').includes('DocuSign configuration missing')) {
        return res.status(503).json({ error: error.message });
      }
      return res.status(500).json({ error: error.message || 'Unable to send contract through DocuSign.' });
    }
  });

  app.get('/api/contingencies', async (req, res) => {
    res.json(state.contingencies);
  });

  app.post('/api/contingencies', async (req, res) => {
    const payload = req.body || {};
    const contingency = {
      id: Date.now(),
      createdAt: new Date().toISOString(),
      status: payload.status || 'Draft',
      ownerNames: payload.ownerNames || '',
      agreementDate: payload.agreementDate || '',
      propertyAddress: payload.propertyAddress || '',
      city: payload.city || '',
      state: payload.state || '',
      zip: payload.zip || '',
      inspectionDate: payload.inspectionDate || '',
      ownerPhone: payload.ownerPhone || '',
      ownerEmail: payload.ownerEmail || '',
      insuranceCarrier: payload.insuranceCarrier || '',
      stormLossDate: payload.stormLossDate || '',
      claimNumber: payload.claimNumber || '',
      policyNumber: payload.policyNumber || '',
      representativeName: payload.representativeName || '',
      representativeLicense: payload.representativeLicense || '',
      representativePhone: payload.representativePhone || '',
      representativeEmail: payload.representativeEmail || '',
      slopeFront: !!payload.slopeFront,
      slopeRear: !!payload.slopeRear,
      slopeLeft: !!payload.slopeLeft,
      slopeRight: !!payload.slopeRight,
      slopeAll: !!payload.slopeAll,
      areaMainRoof: !!payload.areaMainRoof,
      areaGarage: !!payload.areaGarage,
      areaAddition: !!payload.areaAddition,
      areaShed: !!payload.areaShed,
      areaInterior: !!payload.areaInterior,
      damageLocationNotes: payload.damageLocationNotes || '',
      owner1Signature: payload.owner1Signature || '',
      owner1SignatureDate: payload.owner1SignatureDate || '',
      owner2Signature: payload.owner2Signature || '',
      owner2SignatureDate: payload.owner2SignatureDate || '',
      representativeSignature: payload.representativeSignature || '',
      representativeSignatureDate: payload.representativeSignatureDate || '',
      sourceEstimateId: payload.sourceEstimateId || '',
      sourceLeadId: payload.sourceLeadId || ''
    };

    state.contingencies.unshift(contingency);
    addAuditEvent(state, req.user, 'created', 'contingency', contingency);
    await storage.save();
    res.status(201).json(contingency);
  });

  app.put('/api/contingencies/:id', async (req, res) => {
    const contingency = state.contingencies.find((item) => String(item.id) === req.params.id);
    if (!contingency) return res.status(404).json({ error: 'Contingency not found' });
    Object.assign(contingency, req.body, { id: contingency.id, createdAt: contingency.createdAt, updatedAt: new Date().toISOString() });
    addAuditEvent(state, req.user, 'updated', 'contingency', contingency);
    await storage.save();
    res.json(contingency);
  });

  app.get('/api/contingencies/:id/pdf', async (req, res) => {
    const contingency = state.contingencies.find((item) => String(item.id) === req.params.id);
    if (!contingency) return res.status(404).json({ error: 'Contingency not found' });

    try {
      const templatePath = path.join(__dirname, 'public', 'MCR_Insurance_Roofing_Contingency_Form.pdf');
      const templateBytes = fs.readFileSync(templatePath);
      const pdf = await PdfLibDocument.load(templateBytes);
      const form = pdf.getForm();

      const textFields = {
        owner_names: contingency.ownerNames,
        agreement_date: contingency.agreementDate,
        property_address: contingency.propertyAddress,
        city: contingency.city,
        state: contingency.state,
        zip: contingency.zip,
        inspection_date: contingency.inspectionDate,
        owner_phone: contingency.ownerPhone,
        owner_email: contingency.ownerEmail,
        insurance_carrier: contingency.insuranceCarrier,
        storm_loss_date: contingency.stormLossDate,
        claim_number: contingency.claimNumber,
        policy_number: contingency.policyNumber,
        representative_name: contingency.representativeName,
        representative_license: contingency.representativeLicense,
        representative_phone: contingency.representativePhone,
        representative_email: contingency.representativeEmail,
        damage_location_notes: contingency.damageLocationNotes,
        signature_date_1: contingency.owner1SignatureDate,
        signature_date_2: contingency.owner2SignatureDate,
        signature_date_3: contingency.representativeSignatureDate
      };

      Object.entries(textFields).forEach(([name, value]) => {
        try {
          const field = form.getTextField(name);
          field.setText(String(value || ''));
        } catch (_) {}
      });

      const checkboxFields = {
        slope_front: contingency.slopeFront,
        slope_rear: contingency.slopeRear,
        slope_left: contingency.slopeLeft,
        slope_right: contingency.slopeRight,
        slope_all: contingency.slopeAll,
        area_main_roof: contingency.areaMainRoof,
        area_garage: contingency.areaGarage,
        area_addition: contingency.areaAddition,
        area_shed: contingency.areaShed,
        area_interior: contingency.areaInterior
      };

      Object.entries(checkboxFields).forEach(([name, checked]) => {
        try {
          const field = form.getCheckBox(name);
          if (checked) field.check(); else field.uncheck();
        } catch (_) {}
      });

      const filledBytes = await pdf.save({ useObjectStreams: false });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${contingency.ownerNames || 'contingency'}-contingency.pdf"`);
      res.send(Buffer.from(filledBytes));
    } catch (error) {
      res.status(500).json({ error: error.message || 'Unable to generate contingency PDF' });
    }
  });

  app.post('/api/contingencies/:id/send-docusign', async (req, res) => {
    const contingency = state.contingencies.find((item) => String(item.id) === req.params.id);
    if (!contingency) return res.status(404).json({ error: 'Contingency not found' });

    const signerEmail = String(req.body.signerEmail || contingency.ownerEmail || '').trim();
    const signerName = String(req.body.signerName || contingency.ownerNames || '').trim();
    if (!signerEmail) return res.status(400).json({ error: 'Signer email is required.' });

    try {
      const auth = await getDocuSignAccessToken();
      const pdfBuffer = await createContingencyPdfBuffer(contingency);
      const envelope = {
        status: 'sent',
        emailSubject: `MCR Insurance Roofing Contingency for signature`,
        documents: [{
          documentBase64: pdfBuffer.toString('base64'),
          name: `MCR-Contingency-${contingency.id}.pdf`,
          fileExtension: 'pdf',
          documentId: '1'
        }],
        recipients: {
          signers: [{
            email: signerEmail,
            name: signerName,
            recipientId: '1',
            routingOrder: '1',
            tabs: {
              signHereTabs: [{ documentId: '1', pageNumber: '1', xPosition: '120', yPosition: '695' }],
              fullNameTabs: [{ documentId: '1', pageNumber: '1', xPosition: '140', yPosition: '735' }],
              dateSignedTabs: [{ documentId: '1', pageNumber: '1', xPosition: '470', yPosition: '735' }]
            }
          }]
        }
      };

      const envelopeUrl = `${auth.baseUri.replace(/\/$/, '')}/restapi/v2.1/accounts/${auth.accountId}/envelopes`;
      const envelopeResponse = await fetch(envelopeUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(envelope)
      });
      const envelopeText = await envelopeResponse.text();
      let envelopeData = {};
      try { envelopeData = JSON.parse(envelopeText); } catch (_) {}
      if (!envelopeResponse.ok) return res.status(envelopeResponse.status).json({ error: envelopeData.message || envelopeText || 'DocuSign envelope could not be created.' });

      contingency.status = 'Sent';
      contingency.signatureStatus = 'Sent';
      contingency.docusignEnvelopeId = envelopeData.envelopeId || '';
      contingency.signerEmail = signerEmail;
      contingency.signerName = signerName;
      contingency.sentAt = new Date().toISOString();
      contingency.updatedAt = new Date().toISOString();
      addAuditEvent(state, req.user, 'sent contingency for signature', 'contingency', contingency);
      await storage.save();

      return res.status(201).json({ envelopeId: contingency.docusignEnvelopeId, signerEmail, signerName, status: 'Sent' });
    } catch (error) {
      if (String(error.message || '').includes('DocuSign configuration missing')) {
        return res.status(503).json({ error: error.message });
      }
      return res.status(500).json({ error: error.message || 'Unable to send contingency through DocuSign.' });
    }
  });

  app.delete('/api/contingencies/:id', async (req, res) => {
    const index = state.contingencies.findIndex((item) => String(item.id) === req.params.id);
    if (index === -1) return res.status(404).json({ error: 'Contingency not found' });
    const [contingency] = state.contingencies.splice(index, 1);
    addAuditEvent(state, req.user, 'deleted', 'contingency', contingency);
    await storage.save();
    res.json({ deleted: true, id: contingency.id });
  });

  app.delete('/api/contracts/:id', async (req, res) => {
    const index = state.contracts.findIndex((item) => String(item.id) === req.params.id);
    if (index === -1) return res.status(404).json({ error: 'Contract not found' });
    const [contract] = state.contracts.splice(index, 1);
    addAuditEvent(state, req.user, 'deleted', 'contract', contract);
    await storage.save();
    res.json({ deleted: true, id: contract.id });
  });

  app.post('/api/estimates', async (req, res) => {
    const estimate = buildEstimate(req.body);

    state.estimates.unshift(estimate);
    addAuditEvent(state, req.user, 'created', 'estimate', estimate);
    await storage.save();
    res.status(201).json(estimate);
  });

  app.put('/api/estimates/:id', async (req, res) => {
    const estimate = state.estimates.find((item) => String(item.id) === req.params.id);
    if (!estimate) return res.status(404).json({ error: 'Estimate not found' });

    Object.assign(estimate, buildEstimate(req.body, estimate));
    addAuditEvent(state, req.user, 'updated', 'estimate', estimate);
    await storage.save();
    res.json(estimate);
  });

  app.delete('/api/estimates/:id', async (req, res) => {
    const index = state.estimates.findIndex((item) => String(item.id) === req.params.id);
    if (index === -1) return res.status(404).json({ error: 'Estimate not found' });

    const [estimate] = state.estimates.splice(index, 1);
    addAuditEvent(state, req.user, 'deleted', 'estimate', estimate);
    await storage.save();
    res.json({ deleted: true, id: estimate.id });
  });

  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const app = createApp({
    clearCustomers: true
  });
  app.locals.ready
    .then(() => app.listen(PORT, () => {
      console.log(`MCR CRM running on http://localhost:${PORT}`);
    }))
    .catch((error) => {
      console.error('Unable to start CRM database:', error.message);
      process.exitCode = 1;
    });
}

module.exports = { buildEstimate, createApp, getOverview, getReport, isWithinDateRange, loadState, defaultState, LEAD_PIPELINE_STAGES, normalizeLeadStage };
