const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const XLSX = require('xlsx');

const defaultState = {
  leads: [],
  jobs: [],
  estimates: [],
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

function cleanText(value) {
  return String(value ?? '').trim();
}

function parseSpreadsheetValue(value) {
  const numeric = Number(String(value ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(numeric) ? numeric : 0;
}

function customerIdentity(customer) {
  return [
    cleanText(customer.name).toLowerCase(),
    cleanText(customer.email).toLowerCase(),
    cleanText(customer.phone)
  ].join('|');
}

function importWorkbookCustomers(state, workbookPath) {
  if (!fs.existsSync(workbookPath)) return { added: 0, updated: 0, skipped: 0 };

  const workbook = XLSX.readFile(workbookPath, { cellDates: true });
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'November', 'December'];
  const existingByIdentity = new Map(state.customers.map((customer) => [customerIdentity(customer), customer]));
  let added = 0;
  let updated = 0;
  let skipped = 0;

  monthNames.forEach((month) => {
    const sheet = workbook.Sheets[month];
    if (!sheet) return;

    XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false }).forEach((row) => {
      const name = cleanText(row.Customer);
      if (!name) {
        skipped += 1;
        return;
      }

      const customer = {
        name,
        phone: cleanText(row['Phone Number']),
        email: cleanText(row['Email Address']),
        address: cleanText(row['Street Address']),
        city: cleanText(row.City),
        state: cleanText(row['State/Country']),
        zip: cleanText(row['Zip Code']),
        notes: cleanText(row.Notes),
        status: cleanText(row['Opportunity Status']) || 'Active',
        assignee: cleanText(row.Assignee),
        opportunityStatus: cleanText(row['Opportunity Status']),
        opportunityStage: cleanText(row['Opportunity Stage']),
        opportunityLastModified: cleanText(row['Opportunity Last Modified']),
        opportunityValue: parseSpreadsheetValue(row['$ Value']),
        dateCreated: cleanText(row['Date Created']),
        sourceMonth: month,
        sourceWorkbook: 'MCR Spreadsheet 2026.xlsx'
      };
      const identity = customerIdentity(customer);
      const existing = existingByIdentity.get(identity);

      if (existing) {
        Object.assign(existing, customer, {
          notes: customer.notes || existing.notes || '',
          assignedUsers: existing.assignedUsers || []
        });
        updated += 1;
      } else {
        const imported = {
          id: `${month}-${Date.now()}-${added + 1}`,
          createdAt: customer.dateCreated || new Date().toISOString(),
          assignedUsers: [],
          ...customer
        };
        state.customers.unshift(imported);
        existingByIdentity.set(identity, imported);
        added += 1;
      }
    });
  });

  return { added, updated, skipped };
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
  if (options.importWorkbook) {
    app.locals.ready = storage.ready.then(async () => {
      importWorkbookCustomers(state, options.workbookPath);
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

  app.get('/api/customers', (req, res) => {
    res.json(state.customers);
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
      source: req.body.source || 'Website',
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

  app.post('/api/leads/:id/convert-to-customer', async (req, res) => {
    const lead = state.leads.find((item) => String(item.id) === req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const existing = state.customers.find((customer) => {
      const samePhone = lead.phone && customer.phone && String(lead.phone).replace(/\D/g, '') === String(customer.phone).replace(/\D/g, '');
      const sameEmail = lead.email && customer.email && String(lead.email).toLowerCase() === String(customer.email).toLowerCase();
      const sameName = String(lead.customer || '').trim().toLowerCase() === String(customer.name || '').trim().toLowerCase();
      return samePhone || sameEmail || (sameName && lead.phone && String(customer.phone || '').trim() === String(lead.phone).trim());
    });

    const customerData = {
      id: existing?.id || Date.now(),
      createdAt: existing?.createdAt || lead.createdAt || new Date().toISOString(),
      name: lead.customer || existing?.name || 'New customer',
      phone: lead.phone || existing?.phone || '',
      email: lead.email || existing?.email || '',
      address: existing?.address || '',
      city: existing?.city || '',
      state: existing?.state || '',
      zip: existing?.zip || '',
      notes: existing?.notes ? `${existing.notes}\n\nConverted from lead: ${lead.nextAction || 'Follow up'}` : `Converted from lead. Source: ${lead.source || 'Unknown'}. Next action: ${lead.nextAction || 'Follow up'}`,
      status: 'Active',
      assignee: existing?.assignee || '',
      opportunityStatus: lead.status || existing?.opportunityStatus || 'Open',
      opportunityStage: normalizeLeadStage(lead.stage),
      opportunityLastModified: new Date().toISOString(),
      opportunityValue: Number(lead.value) || existing?.opportunityValue || 0,
      dateCreated: lead.createdAt || existing?.dateCreated || '',
      sourceMonth: existing?.sourceMonth || '',
      sourceWorkbook: existing?.sourceWorkbook || '',
      assignedUsers: existing?.assignedUsers || [],
      convertedFromLeadId: lead.id,
      convertedAt: new Date().toISOString()
    };

    if (existing) {
      Object.assign(existing, customerData);
      addAuditEvent(state, req.user, 'converted lead to customer', 'customer', existing);
      await storage.save();
      return res.json({ customer: existing, updated: true });
    }

    state.customers.unshift(customerData);
    addAuditEvent(state, req.user, 'converted lead to customer', 'customer', customerData);
    await storage.save();
    res.status(201).json({ customer: customerData, updated: false });
  });

  app.put('/api/leads/:id', async (req, res) => {
    const lead = state.leads.find((item) => String(item.id) === req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    Object.assign(lead, {
      customer: req.body.customer || lead.customer,
      phone: req.body.phone || '',
      source: req.body.source || '',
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

  app.post('/api/customers', async (req, res) => {
    const customer = {
      id: Date.now(),
      createdAt: new Date().toISOString(),
      name: req.body.name || 'New customer',
      phone: req.body.phone || '',
      email: req.body.email || '',
      address: req.body.address || '',
      city: req.body.city || '',
      state: req.body.state || '',
      zip: req.body.zip || '',
      notes: req.body.notes || '',
      status: req.body.status || 'Active',
      assignee: req.body.assignee || '',
      opportunityStatus: req.body.opportunityStatus || '',
      opportunityStage: req.body.opportunityStage || '',
      opportunityLastModified: req.body.opportunityLastModified || '',
      opportunityValue: Number(req.body.opportunityValue) || 0,
      dateCreated: req.body.dateCreated || '',
      sourceMonth: req.body.sourceMonth || '',
      sourceWorkbook: req.body.sourceWorkbook || '',
      assignedUsers: normalizeAssignedUsers(req.body.assignedUsers, users)
    };

    state.customers.unshift(customer);
    addAuditEvent(state, req.user, 'created', 'customer', customer);
    await storage.save();
    res.status(201).json(customer);
  });

  app.put('/api/customers/:id', async (req, res) => {
    const customer = state.customers.find((item) => String(item.id) === req.params.id);
    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    Object.assign(customer, {
      name: req.body.name || customer.name,
      phone: req.body.phone || '',
      email: req.body.email || '',
      address: req.body.address || '',
      city: req.body.city || '',
      state: req.body.state || '',
      zip: req.body.zip || '',
      notes: req.body.notes || '',
      status: req.body.status || 'Active',
      assignee: req.body.assignee || '',
      opportunityStatus: req.body.opportunityStatus || '',
      opportunityStage: req.body.opportunityStage || '',
      opportunityLastModified: req.body.opportunityLastModified || '',
      opportunityValue: Number(req.body.opportunityValue) || 0,
      dateCreated: req.body.dateCreated || '',
      sourceMonth: req.body.sourceMonth || '',
      sourceWorkbook: req.body.sourceWorkbook || '',
      assignedUsers: req.body.assignedUsers === undefined
        ? customer.assignedUsers || []
        : normalizeAssignedUsers(req.body.assignedUsers, users)
    });
    addAuditEvent(state, req.user, 'updated', 'customer', customer);
    await storage.save();
    res.json(customer);
  });

  app.delete('/api/customers/:id', async (req, res) => {
    const index = state.customers.findIndex((item) => String(item.id) === req.params.id);
    if (index === -1) return res.status(404).json({ error: 'Customer not found' });

    const [customer] = state.customers.splice(index, 1);
    addAuditEvent(state, req.user, 'deleted', 'customer', customer);
    await storage.save();
    res.json({ deleted: true, id: customer.id });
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
    importWorkbook: true,
    workbookPath: path.join(__dirname, 'MCR Spreadsheet 2026.xlsx')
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

module.exports = { buildEstimate, createApp, getOverview, getReport, isWithinDateRange, loadState, defaultState, importWorkbookCustomers, LEAD_PIPELINE_STAGES, normalizeLeadStage };
