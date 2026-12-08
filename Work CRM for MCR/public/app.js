const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0
});

let currentRole = 'administrator';
let pipelineLeads = [];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function renderAssignableUsers(users) {
  const select = document.getElementById('customer-assigned-users');
  if (!select) return;
  select.replaceChildren();
  users.forEach((user) => {
    const option = document.createElement('option');
    option.value = user.username;
    option.textContent = `${user.username} (${user.role})`;
    select.append(option);
  });
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Request failed');
  }
  return response.json();
}

function renderOverview(data) {
  const cards = [
    { label: 'Total leads', value: data.totalLeads, change: '+12% vs last month' },
    { label: 'Booked jobs', value: data.bookedJobs, change: '+3 this week' },
    { label: 'Revenue', value: money.format(data.revenueThisMonth), change: '+9.4%' },
    { label: 'Follow ups', value: data.followUpsDue, change: '2 due today' },
    { label: 'Win rate', value: `${data.winRate}%`, change: 'Healthy pipeline' }
  ];

  document.getElementById('overview').innerHTML = cards
    .map(
      (card) => `
        <div class="metric-card">
          <div class="metric-label">${card.label}</div>
          <div class="metric-value">${card.value}</div>
          <div class="metric-change">${card.change}</div>
        </div>
      `
    )
    .join('');
}

let allLeads = [];

function renderLeadCards(leads) {
  const root = document.getElementById('lead-list-full');
  if (!root) return;

  root.innerHTML = leads
    .map((lead) => `
      <article class="lead-directory-card">
        <div class="lead-directory-heading">
          <div>
            <strong>${escapeHtml(lead.customer)}</strong>
            <div class="meta">${escapeHtml(lead.phone)}${lead.source ? ` • ${escapeHtml(lead.source)}` : ''}</div>
          </div>
          <span class="badge">${escapeHtml(normalizeLeadStage(lead.stage))}</span>
        </div>
        <div class="lead-directory-grid">
          <div><span>Email</span><strong>${escapeHtml(lead.email || 'N/A')}</strong></div>
          <div><span>Property</span><strong>${escapeHtml([lead.address, lead.city, lead.state, lead.zip].filter(Boolean).join(', ') || 'Not provided')}</strong></div>
          <div><span>Project value</span><strong>${money.format(Number(lead.value) || 0)}</strong></div>
          <div><span>Status</span><strong>${escapeHtml(lead.status || 'New')}</strong></div>
          <div><span>Project / roof</span><strong>${escapeHtml([lead.projectType, lead.roofType].filter(Boolean).join(' / ') || 'Not provided')}</strong></div>
          <div><span>Roof size / pitch</span><strong>${escapeHtml([lead.roofSize, lead.roofPitch].filter(Boolean).join(' / ') || 'Not provided')}</strong></div>
          <div><span>Assigned rep</span><strong>${escapeHtml(lead.assignee || 'Unassigned')}</strong></div>
          <div><span>Source</span><strong>${escapeHtml([lead.source, lead.sourceMonth].filter(Boolean).join(' / ') || 'Unknown')}</strong></div>
          <div><span>Follow-up date</span><strong>${lead.followUpDate || 'Not set'}</strong></div>
          <div><span>Next action date</span><strong>${lead.nextActionDate || 'Not set'}</strong></div>
          <div><span>Next action</span><strong>${escapeHtml(lead.nextAction || 'Follow up')}</strong></div>
          <div><span>Added</span><strong>${lead.createdAt ? new Date(lead.createdAt).toLocaleDateString() : 'Unknown'}</strong></div>
        </div>
        ${lead.notes ? `<div class="lead-directory-notes"><strong>Notes:</strong> ${escapeHtml(lead.notes)}</div>` : ''}
        <div class="lead-directory-actions">
          <button class="secondary-btn edit-lead" data-id="${escapeHtml(lead.id)}" type="button">Edit</button>
          <button class="danger-btn delete-lead" data-id="${escapeHtml(lead.id)}" type="button">Delete</button>
        </div>
      </article>
    `).join('') || '<p class="pipeline-empty">No leads match the current filters.</p>';
}

function populateLeadFilters(leads) {
  const stageSelect = document.getElementById('lead-stage-filter');
  const statusSelect = document.getElementById('lead-status-filter');
  if (!stageSelect || !statusSelect) return;

  const stages = [...new Set(leads.map((lead) => normalizeLeadStage(lead.stage)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const statuses = [...new Set(leads.map((lead) => String(lead.status || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const stageValue = stageSelect.value;
  const statusValue = statusSelect.value;
  stageSelect.innerHTML = '<option value="">All stages</option>' + stages.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
  statusSelect.innerHTML = '<option value="">All statuses</option>' + statuses.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
  if (stages.includes(stageValue)) stageSelect.value = stageValue;
  if (statuses.includes(statusValue)) statusSelect.value = statusValue;
}

function applyLeadFilters() {
  const search = (document.getElementById('lead-search')?.value || '').toLowerCase().trim();
  const stage = document.getElementById('lead-stage-filter')?.value || '';
  const status = document.getElementById('lead-status-filter')?.value || '';
  const sort = document.getElementById('lead-sort')?.value || 'newest';

  const filtered = allLeads.filter((lead) => {
    const searchable = [lead.customer, lead.phone, lead.email, lead.address, lead.city, lead.state, lead.zip, lead.source, lead.assignee, lead.projectType, lead.roofType, lead.nextAction, lead.status, lead.stage, lead.notes]
      .map((value) => String(value || '').toLowerCase()).join(' ');
    if (search && !searchable.includes(search)) return false;
    if (stage && normalizeLeadStage(lead.stage) !== stage) return false;
    if (status && String(lead.status || '') !== status) return false;
    return true;
  }).sort((a, b) => {
    if (sort === 'name') return String(a.customer || '').localeCompare(String(b.customer || ''));
    if (sort === 'value-desc') return Number(b.value || 0) - Number(a.value || 0);
    if (sort === 'value-asc') return Number(a.value || 0) - Number(b.value || 0);
    const difference = (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
    return sort === 'oldest' ? difference : -difference;
  });

  document.getElementById('lead-results-meta').textContent = `${filtered.length} of ${allLeads.length} leads`;
  renderLeadCards(filtered);
}

function clearLeadFilters() {
  document.getElementById('lead-search').value = '';
  document.getElementById('lead-stage-filter').value = '';
  document.getElementById('lead-status-filter').value = '';
  document.getElementById('lead-sort').value = 'newest';
  applyLeadFilters();
}

function renderLeads(leads, targetId = 'leads') {
  if (targetId === 'lead-list-full') {
    allLeads = Array.isArray(leads) ? leads : [];
    populateLeadFilters(allLeads);
    applyLeadFilters();
    return;
  }

  const root = document.getElementById(targetId);
  if (!root) return;

  root.innerHTML = leads
    .map(
      (lead) => `
        <div class="lead-row">
          <div class="lead-main">
            <strong>${lead.customer}</strong>
            <div class="meta">${lead.phone} • ${lead.source}</div>
          </div>
          <div>
            <strong>${money.format(lead.value)}</strong>
            <div class="meta">Project value</div>
          </div>
          <div>
            <strong>${lead.stage}</strong>
            <div class="meta">${lead.status}</div>
          </div>
          <span class="badge">${lead.nextAction}</span>
          <button class="secondary-btn edit-lead" data-id="${lead.id}" type="button">Edit</button>
          <button class="danger-btn delete-lead" data-id="${lead.id}" type="button">Delete</button>
        </div>
      `
    )
    .join('');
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
  return LEAD_PIPELINE_STAGES.find((stage) => stage.toLowerCase() === normalized)
    || 'New Lead';
}

function renderPipeline() {
  const search = document.getElementById('pipeline-search').value.trim().toLowerCase();
  const sort = document.getElementById('pipeline-sort').value;
  const stages = [
    { key: 'new lead', label: 'New Lead' },
    { key: 'followed up by nate', label: 'Followed Up by Nate' },
    { key: 'unqualified', label: 'Unqualified' },
    { key: 'inspection scheduled', label: 'Inspection Scheduled' },
    { key: 'inspection complete', label: 'Inspection Complete' },
    { key: 'estimate sent', label: 'Estimate Sent' },
    { key: 'estimate is needed', label: 'Estimate is Needed' },
    { key: 'estimate follow-up needed', label: 'Estimate Follow-Up Needed' },
    { key: 'estimate follow-up complete', label: 'Estimate Follow-Up Complete' },
    { key: 'insurance inspection needed', label: 'Insurance Inspection Needed' },
    { key: 'insurance inspection follow-up needed', label: 'Insurance Inspection Follow-Up Needed' },
    { key: 'lost', label: 'Lost' },
    { key: 'won', label: 'Won' }
  ];
  const groups = new Map(stages.map((stage) => [stage.key, { ...stage, leads: [] }]));

  pipelineLeads.forEach((lead) => {
    if (![lead.customer, lead.phone, lead.source, lead.status, lead.nextAction, lead.stage]
      .some((value) => String(value || '').toLowerCase().includes(search))) return;
    const stage = normalizeLeadStage(lead.stage);
    const key = stage.toLowerCase();
    if (!groups.has(key)) groups.set(key, { key, label: stage, leads: [] });
    groups.get(key).leads.push(lead);
  });

  document.getElementById('lead-pipeline').innerHTML = [...groups.values()].map((group, index) => {
    group.leads.sort((a, b) => {
      if (sort === 'name') return String(a.customer || '').localeCompare(String(b.customer || ''));
      const difference = (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
      return sort === 'oldest' ? difference : -difference;
    });
    const total = group.leads.reduce((sum, lead) => sum + (Number(lead.value) || 0), 0);
    return `
      <section class="pipeline-column pipeline-color-${index % 5}">
        <div class="pipeline-column-heading">
          <h4>${escapeHtml(group.label)}</h4>
          <p>${group.leads.length} ${group.leads.length === 1 ? 'Lead' : 'Leads'} <span>${money.format(total)}</span></p>
        </div>
        <div class="pipeline-cards">
          ${group.leads.map((lead) => `
            <article class="pipeline-card">
              <div class="pipeline-card-top">
                <strong>${escapeHtml(lead.customer)}</strong>
                <button class="pipeline-edit edit-lead" data-id="${escapeHtml(lead.id)}" type="button" aria-label="Edit ${escapeHtml(lead.customer)}">Edit</button>
              </div>
              <div class="pipeline-card-details">
                <span>${escapeHtml(lead.source || 'No source')}</span>
                <strong>${money.format(Number(lead.value) || 0)}</strong>
              </div>
              <div class="pipeline-card-footer">
                <span>${escapeHtml(lead.status || 'New')}</span>
                <span>${escapeHtml(lead.nextAction || 'Follow up')}</span>
              </div>
            </article>
          `).join('') || '<p class="pipeline-empty">No leads in this stage</p>'}
        </div>
      </section>
    `;
  }).join('');
  applyPermissions(currentRole);
}

function renderJobs(jobs, targetId = 'jobs') {
  const root = document.getElementById(targetId);
  if (!root) return;

  root.innerHTML = jobs
    .map(
      (job) => `
        <div class="job-row">
          <div>
            <strong>${job.customer}</strong>
            <div class="meta">${job.type}</div>
          </div>
          <div>
            <strong>${job.status}</strong>
            <div class="meta">Job status</div>
          </div>
          <div>
            <strong>${job.crew}</strong>
            <div class="meta">${job.scheduledDate ? `Starts ${job.scheduledDate}` : 'Crew'}</div>
          </div>
          <div>
            <strong>${money.format(job.value)}</strong>
            <div class="meta">${job.nextMilestone}${job.address ? ` • ${job.address}` : ''}</div>
          </div>
          <button class="secondary-btn edit-job" data-id="${job.id}" type="button">Edit</button>
          <button class="danger-btn delete-job" data-id="${job.id}" type="button">Delete</button>
        </div>
      `
    )
    .join('');
}

function renderEstimates(estimates, targetId = 'estimates') {
  const root = document.getElementById(targetId);
  if (!root) return;

  root.innerHTML = estimates
    .map(
      (estimate) => `
        <div class="estimate-row">
          <div>
            <strong>${estimate.customer}</strong>
            <div class="meta">${estimate.project}${estimate.roofType ? ` • ${estimate.roofType}` : ''}${estimate.roofArea ? ` • ${Number(estimate.roofArea).toLocaleString()} sq ft` : ''}</div>
          </div>
          <div>
            <strong>${money.format(estimate.total)}</strong>
            <div class="meta">${estimate.lineItems?.length || 0} line items</div>
          </div>
          <div>
            <strong>${money.format(estimate.subtotal || estimate.total)}</strong>
            <div class="meta">Subtotal${estimate.taxRate ? ` • ${estimate.taxRate}% tax` : ''}</div>
          </div>
          <span class="badge">${estimate.status}</span>
          <button class="secondary-btn view-estimate" data-id="${estimate.id}" type="button">View</button>
          <button class="secondary-btn edit-estimate" data-id="${estimate.id}" type="button">Edit</button>
          <button class="danger-btn delete-estimate" data-id="${estimate.id}" type="button">Delete</button>
        </div>
      `
    )
    .join('') || '<p class="pipeline-empty">No customers match the current filters.</p>';
}

function renderCustomers(customers) {
  allCustomers = Array.isArray(customers) ? customers : [];
  populateCustomerFilters(allCustomers);
  applyCustomerFilters();
}

function renderEstimateOverview(estimates) {
  const root = document.getElementById('estimate-overview');
  if (!root) return;
  const totalValue = estimates.reduce((sum, estimate) => sum + Number(estimate.total || 0), 0);
  const openCount = estimates.filter((estimate) => !['approved', 'declined'].includes((estimate.status || '').toLowerCase())).length;
  const average = estimates.length ? totalValue / estimates.length : 0;
  const cards = [
    { label: 'Total estimates', value: String(estimates.length), tone: 'neutral' },
    { label: 'Open quotes', value: String(openCount), tone: 'green' },
    { label: 'Quoted value', value: money.format(totalValue), tone: 'blue' },
    { label: 'Average estimate', value: money.format(average), tone: 'gold' }
  ];
  root.innerHTML = cards.map((card) => `
    <div class="estimate-stat ${card.tone}">
      <span>${card.label}</span>
      <strong>${card.value}</strong>
    </div>
  `).join('');
}

function renderEstimateDetail(estimate) {
  const root = document.getElementById('estimate-detail');
  if (!root) return;

  const summary = estimate.estimateSummary || {
    subtotal: estimate.subtotal || 0,
    discount: estimate.discount || 0,
    tax: estimate.tax || 0,
    total: estimate.total || 0
  };

  const workItems = (estimate.lineItems || []).map((item, index) => `
    <tr>
      <td class="mcr-work-number">${String(index + 1).padStart(2, '0')}</td>
      <td><strong>${item.description}</strong>${item.notes ? `<div class="mcr-table-note">${item.notes}</div>` : ''}</td>
      <td>${item.quantity} ${item.category ? `<span class="mcr-table-note">${item.category}</span>` : ''}</td>
      <td class="mcr-money">${money.format(item.lineTotal ?? (item.quantity * item.unitPrice))}</td>
    </tr>
  `).join('');

  const estimateDate = estimate.createdAt ? new Date(estimate.createdAt).toLocaleDateString() : new Date().toLocaleDateString();
  root.innerHTML = `
    <div class="mcr-estimate-document">
      <div class="mcr-estimate-toolbar">
        <span class="badge">${estimate.status}</span>
        <button class="primary-btn convert-estimate" data-id="${estimate.id}" type="button">Create job</button>
        <button class="primary-btn create-contract" data-id="${estimate.id}" type="button">Create Contract</button>
        <button class="secondary-btn email-estimate" type="button">Send to customer</button>
        <button class="primary-btn print-estimate" type="button">Print / Save PDF</button>
      </div>

      <header class="mcr-estimate-header">
        <div class="mcr-estimate-title">
          <p>MCR Project Estimate</p>
          <span>Proposed scope and pricing</span>
        </div>
      </div>

      <div class="mcr-document-meta">
        <span><strong>Estimate:</strong> ${estimate.docNo || estimate.id}</span>
        <span><strong>Date:</strong> ${estimateDate}</span>
        <span><strong>Job:</strong> ${estimate.id}</span>
      </div>

      <section class="mcr-estimate-section mcr-estimate-client">
        <div><strong>Customer:</strong> ${estimate.customer || 'N/A'}<br><strong>Additional owner:</strong> ${estimate.coClient || 'N/A'}</div>
        <div><strong>Project address:</strong> ${estimate.propertyAddress || 'N/A'}<br><strong>Mailing address:</strong> ${estimate.mailingAddress || 'N/A'}</div>
        <div><strong>Phone:</strong> ${estimate.phone || 'N/A'} &nbsp; <strong>Email:</strong> ${estimate.email || 'N/A'}<br><strong>Representative:</strong> ${estimate.repName || 'N/A'} &nbsp; ${estimate.repPhone || ''} &nbsp; ${estimate.repEmail || ''}</div>
        <div><strong>Salesperson MHIC license:</strong> ${estimate.repLicense || 'N/A'}</div>
      </section>

      <p class="mcr-estimate-intro">Thank you for the opportunity to serve you. We propose the following work for <strong>${estimate.project || 'the proposed project'}</strong>. This estimate is valid through <strong>${estimate.validUntil || 'the specified validity date'}</strong>.</p>

      <section class="mcr-estimate-section">
        <h3>Included scope and pricing</h3>
        <table class="mcr-work-table">
          <thead><tr><th>#</th><th>Work item and included scope</th><th>Quantity or basis</th><th>Amount</th></tr></thead>
          <tbody>${workItems || '<tr><td colspan="4">No work items added</td></tr>'}</tbody>
        </table>
      </section>

      <section class="mcr-estimate-section mcr-estimate-split">
        <div>
          <h3>Price summary</h3>
          <div class="mcr-summary-row"><span>Included scope subtotal</span><strong>${money.format(summary.subtotal || estimate.subtotal || 0)}</strong></div>
          <div class="mcr-summary-row"><span>Discount deducted</span><strong>${money.format(summary.discount || estimate.discount || 0)}</strong></div>
          <div class="mcr-summary-row"><span>Taxes and fees</span><strong>${money.format(summary.tax || estimate.tax || 0)}</strong></div>
          <div class="mcr-summary-row mcr-summary-total"><span>Total proposed price</span><strong>${money.format(summary.total || estimate.total || 0)}</strong></div>
        </div>
        <div>
          <h3>Materials and selections</h3>
          <p>${estimate.materialsSelections || 'No selections identified.'}</p>
        </div>
      </section>

      <section class="mcr-estimate-section mcr-estimate-detail-grid">
        <div><h3>Scope details</h3><p><strong>Allowances included:</strong> ${estimate.allowances || 'None stated'}<br><strong>Owner supplied materials / responsibilities:</strong> ${estimate.ownerItems || 'None stated'}<br><strong>Exclusions and limits:</strong> ${estimate.exclusions || 'None stated'}</p></div>
        <div><h3>Optional work</h3><p>${estimate.options || 'No optional work identified.'}</p><small>Optional work is excluded from the total unless selected and expressly included in the signed contract.</small></div>
      </section>

      <section class="mcr-estimate-section">
        <h3>Schedule and permits</h3>
        <div class="mcr-estimate-detail-grid">
          <div><p><strong>Approximate start:</strong> ${estimate.startDate || 'To be scheduled'}<br><strong>Approximate substantial completion:</strong> ${estimate.endDate || 'To be scheduled'}<br><strong>Expected duration:</strong> ${estimate.duration || 'To be determined'}</p></div>
          <div><p><strong>Scheduling assumptions:</strong> ${estimate.scheduleNotes || 'To be agreed'}<br><strong>Permit responsibility and fees:</strong> ${estimate.permitTerms || 'As stated in the signed construction contract'}</p></div>
        </div>
      </section>

      <section class="mcr-estimate-section">
        <h3>Proposed payments and warranty</h3>
        <table class="mcr-payment-table">
          <thead><tr><th>Milestone</th><th>Amount</th><th>When payable</th></tr></thead>
          <tbody>
            <tr><td>Initial deposit</td><td>${money.format(estimate.deposit || 0)}</td><td>After both parties sign the construction contract</td></tr>
            <tr><td>Progress payment</td><td>${money.format(estimate.progressPayment || 0)}</td><td>${estimate.progressTrigger || 'At the agreed progress milestone'}</td></tr>
            <tr><td>Final payment</td><td>${money.format(estimate.finalPayment || 0)}</td><td>${estimate.finalTrigger || 'At completion and final walkthrough'}</td></tr>
          </tbody>
        </table>
        <p class="mcr-legal">For Maryland home improvement work, no payment is collected before both parties sign, and the initial deposit may not exceed one third of the contract price.</p>
        <p class="mcr-warranty"><strong>Proposed workmanship warranty:</strong> ${estimate.warrantyYears || 0} years for covered MCR installation defects, subject to the signed contract. Product warranties apply under the manufacturer's written terms.</p>
      </section>

      <section class="mcr-estimate-section mcr-estimate-customer-direction">
        <h3>Customer direction</h3>
        <p><strong>Selected options and requested revisions:</strong> ${estimate.estimateNotes || 'No revisions identified.'}</p>
        <p>This estimate supports planning and preparation of the construction contract. Acknowledgment below authorizes MCR to prepare that contract. Work and payment are authorized through the separate contract signed by both parties.</p>
        <div class="mcr-signature-row"><span><strong>Customer:</strong> ${estimate.customer || ''}</span><span>Signature: __________________________</span><span><strong>Date:</strong> __________________</span></div>
      </section>
    </div>
  `;
  root.hidden = false;
  applyPermissions(currentRole);
  root.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

let allContracts = [];

function renderContracts(contracts) {
  allContracts = Array.isArray(contracts) ? contracts : [];
  applyContractFilters();
}

function getFilteredContracts() {
  const search = (document.getElementById('contract-search')?.value || '').toLowerCase().trim();
  const status = document.getElementById('contract-status-filter')?.value || '';
  return allContracts.filter((contract) => {
    const searchable = [contract.docNo, contract.customer, contract.email, contract.phone, contract.propertyAddress, contract.project]
      .map((value) => String(value || '').toLowerCase()).join(' ');
    return (!search || searchable.includes(search)) && (!status || contract.status === status);
  }).sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

function applyContractFilters() {
  const contracts = getFilteredContracts();
  const meta = document.getElementById('contract-results-meta');
  if (meta) meta.textContent = `${contracts.length} of ${allContracts.length} contracts`;

  const root = document.getElementById('contracts-list');
  if (!root) return;
  root.innerHTML = contracts.map((contract) => `
    <article class="customer-card contract-card">
      <strong>${escapeHtml(contract.docNo)}</strong>
      <div class="meta">${escapeHtml(contract.customer || 'Unknown customer')} • ${escapeHtml(contract.project || 'Construction contract')}</div>
      <div class="meta">${escapeHtml(contract.propertyAddress || 'No project address')}</div>
      <div class="meta"><strong>Total:</strong> ${money.format(contract.total || 0)}</div>
      <span class="badge">${escapeHtml(contract.status || 'Draft')}</span>
      <div class="action-row">
        <button class="secondary-btn view-contract" data-id="${escapeHtml(contract.id)}" type="button">View</button>
        <button class="primary-btn print-contract" data-id="${escapeHtml(contract.id)}" type="button">Print / PDF</button>
        <button class="primary-btn send-contract-docusign" data-id="${escapeHtml(contract.id)}" type="button">Send for Signature</button>
        <button class="danger-btn delete-contract" data-id="${escapeHtml(contract.id)}" type="button">Delete</button>
      </div>
    </article>
  `).join('') || '<p class="pipeline-empty">No contracts match the current filters.</p>';
}

function clearContractFilters() {
  document.getElementById('contract-search').value = '';
  document.getElementById('contract-status-filter').value = '';
  applyContractFilters();
}

function viewContract(contractId) {
  const contract = allContracts.find((item) => String(item.id) === String(contractId));
  if (!contract) return;
  const root = document.getElementById('contract-detail');
  if (!root) return;

  const workItems = (contract.lineItems || []).map((item, index) => `
    <tr><td>${String(index + 1).padStart(2, '0')}</td><td><strong>${escapeHtml(item.description)}</strong>${item.notes ? `<div class="meta">${escapeHtml(item.notes)}</div>` : ''}</td><td>${item.quantity}</td><td>${money.format(item.lineTotal ?? item.quantity * item.unitPrice)}</td></tr>
  `).join('');

  root.innerHTML = `
    <div class="mcr-estimate-document contract-document">
      <div class="mcr-estimate-toolbar">
        <span class="badge">${escapeHtml(contract.status || 'Draft')}</span>
        <button class="primary-btn print-contract-detail" data-id="${escapeHtml(contract.id)}" type="button">Print / Save PDF</button>
        <button class="primary-btn send-contract-docusign" data-id="${escapeHtml(contract.id)}" type="button">Send for Signature</button>
      </div>
      <header class="mcr-estimate-header">
        <div class="mcr-estimate-title">
          <p>MCR Maryland Home Improvement Contract</p>
          <span>Agreed work and payment terms</span>
        </div>
      </header>
      <div class="mcr-document-meta">
        <span><strong>Contract:</strong> ${escapeHtml(contract.docNo)}</span>
        <span><strong>Date:</strong> ${contract.createdAt ? new Date(contract.createdAt).toLocaleDateString() : ''}</span>
        <span><strong>Job:</strong> ${escapeHtml(contract.estimateId)}</span>
      </div>
      <section class="mcr-estimate-section mcr-estimate-client">
        <div><strong>Customer:</strong> ${escapeHtml(contract.customer)}<br><strong>Additional owner:</strong> ${escapeHtml(contract.coClient || 'N/A')}</div>
        <div><strong>Project address:</strong> ${escapeHtml(contract.propertyAddress || 'N/A')}<br><strong>Mailing address:</strong> ${escapeHtml(contract.mailingAddress || 'N/A')}</div>
        <div><strong>Phone:</strong> ${escapeHtml(contract.phone || 'N/A')} &nbsp; <strong>Email:</strong> ${escapeHtml(contract.email || 'N/A')}</div>
      </section>
      <p class="mcr-estimate-intro">Minority Construction &amp; Restoration (MCR) and the customer identified above agree to the following work for <strong>${escapeHtml(contract.project)}</strong>. MCR will provide the labor, materials and services expressly included below.</p>
      <section class="mcr-estimate-section">
        <h3>Included scope and contract price</h3>
        <table class="mcr-work-table"><thead><tr><th>#</th><th>Work item and included scope</th><th>Quantity or basis</th><th>Amount</th></tr></thead><tbody>${workItems || '<tr><td colspan="4">No work items added</td></tr>'}</tbody></table>
      </section>
      <section class="mcr-estimate-section mcr-estimate-split">
        <div><h3>Price summary</h3><div class="mcr-summary-row"><span>Included scope subtotal</span><strong>${money.format(contract.subtotal || 0)}</strong></div><div class="mcr-summary-row"><span>Discount deducted</span><strong>${money.format(contract.discount || 0)}</strong></div><div class="mcr-summary-row"><span>Taxes and fees</span><strong>${money.format(contract.tax || 0)}</strong></div><div class="mcr-summary-row mcr-summary-total"><span>Total contract price</span><strong>${money.format(contract.total || 0)}</strong></div></div>
        <div><h3>Materials and limits</h3><p><strong>Allowances:</strong> ${escapeHtml(contract.allowances || 'None stated')}<br><strong>Owner supplied items:</strong> ${escapeHtml(contract.ownerItems || 'None stated')}<br><strong>Excluded work:</strong> ${escapeHtml(contract.exclusions || 'None stated')}</p></div>
      </section>
      <section class="mcr-estimate-section">
        <h3>Project schedule and payments</h3>
        <p><strong>Start:</strong> ${escapeHtml(contract.startDate || 'To be scheduled')} &nbsp; <strong>Completion:</strong> ${escapeHtml(contract.endDate || 'To be scheduled')} &nbsp; <strong>Duration:</strong> ${escapeHtml(contract.duration || 'To be determined')}</p>
        <table class="mcr-payment-table"><thead><tr><th>Milestone</th><th>Amount</th><th>Condition</th></tr></thead><tbody><tr><td>Initial deposit</td><td>${money.format(contract.deposit || 0)}</td><td>Due only after both parties sign this contract</td></tr><tr><td>Progress payment</td><td>${money.format(contract.progressPayment || 0)}</td><td>${escapeHtml(contract.progressTrigger || 'Agreed progress milestone')}</td></tr><tr><td>Final payment</td><td>${money.format(contract.finalPayment || 0)}</td><td>${escapeHtml(contract.finalTrigger || 'At completion')}</td></tr></tbody></table>
      </section>
      <section class="mcr-estimate-section mcr-estimate-customer-direction">
        <h3>Agreement and signatures</h3>
        <p>By signing, the parties approve the work, contract price, payment schedule, dates, listed documents and terms of this contract.</p>
        <div class="mcr-signature-row"><span><strong>Customer:</strong> ${escapeHtml(contract.customer || '')}</span><span>Signature: __________________________</span><span><strong>Date:</strong> __________________</span></div>
        <div class="mcr-signature-row"><span><strong>Additional owner:</strong> ${escapeHtml(contract.coClient || '')}</span><span>Signature: __________________________</span><span><strong>Date:</strong> __________________</span></div>
        <div class="mcr-signature-row"><span><strong>MCR representative:</strong> __________________</span><span>Signature: __________________________</span><span><strong>Date:</strong> __________________</span></div>
      </section>
    </div>
  `;
  root.hidden = false;
  root.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function printContract(contractId) {
  viewContract(contractId);
  setTimeout(() => window.print(), 100);
}

async function createContractFromEstimate(estimateId) {
  const response = await fetch(`/api/contracts/from-estimate/${estimateId}`, { method: 'POST' });
  if (!response.ok) throw new Error('Failed to create contract');
  const contract = await response.json();
  await loadDashboard();
  setActiveTab('contracts');
  viewContract(contract.id);
}

async function createContingency() {
  const response = await fetch('/api/contingencies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'Draft', agreementDate: new Date().toISOString().slice(0, 10) })
  });
  if (!response.ok) throw new Error('Failed to create contingency');
  const contingency = await response.json();
  await loadDashboard();
  setActiveTab('contingencies');
  viewContingency(contingency.id);
}

let allContingencies = [];

function renderContingencies(contingencies) {
  allContingencies = Array.isArray(contingencies) ? contingencies : [];
  applyContingencyFilters();
}

function getFilteredContingencies() {
  const search = (document.getElementById('contingency-search')?.value || '').toLowerCase().trim();
  const status = document.getElementById('contingency-status-filter')?.value || '';
  return allContingencies.filter((item) => {
    const searchable = [item.ownerNames, item.propertyAddress, item.city, item.state, item.zip, item.insuranceCarrier, item.claimNumber, item.policyNumber]
      .map((value) => String(value || '').toLowerCase()).join(' ');
    return (!search || searchable.includes(search)) && (!status || item.status === status);
  }).sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

function applyContingencyFilters() {
  const items = getFilteredContingencies();
  const meta = document.getElementById('contingency-results-meta');
  if (meta) meta.textContent = `${items.length} of ${allContingencies.length} contingencies`;
  const root = document.getElementById('contingencies-list');
  if (!root) return;
  root.innerHTML = items.map((item) => `
    <article class="customer-card contract-card">
      <strong>${escapeHtml(item.ownerNames || 'Unnamed owner')}</strong>
      <div class="meta">${escapeHtml(item.propertyAddress || 'No property address')}${item.city ? ` • ${escapeHtml(item.city)}` : ''}${item.state ? `, ${escapeHtml(item.state)}` : ''}</div>
      <div class="meta">Claim: ${escapeHtml(item.claimNumber || 'N/A')} • Carrier: ${escapeHtml(item.insuranceCarrier || 'N/A')}</div>
      <span class="badge">${escapeHtml(item.status || 'Draft')}</span>
      <div class="action-row">
        <button class="secondary-btn view-contingency" data-id="${escapeHtml(item.id)}" type="button">View</button>
        <button class="primary-btn print-contingency" data-id="${escapeHtml(item.id)}" type="button">Print / PDF</button>
        <button class="primary-btn send-contingency-docusign" data-id="${escapeHtml(item.id)}" type="button">${item.signatureStatus === 'Sent' ? 'Refresh Status' : 'Send for Signature'}</button>
        <button class="danger-btn delete-contingency" data-id="${escapeHtml(item.id)}" type="button">Delete</button>
      </div>
    </article>
  `).join('') || '<p class="pipeline-empty">No contingencies match the current filters.</p>';
}

function clearContingencyFilters() {
  document.getElementById('contingency-search').value = '';
  document.getElementById('contingency-status-filter').value = '';
  applyContingencyFilters();
}

function viewContingency(contingencyId) {
  const item = allContingencies.find((entry) => String(entry.id) === String(contingencyId));
  if (!item) return;
  const root = document.getElementById('contingency-detail');
  if (!root) return;

  const checked = (value) => value ? 'checked' : '';
  root.innerHTML = `
    <div class="mcr-estimate-document contract-document">
      <div class="mcr-estimate-toolbar">
        <span class="badge">${escapeHtml(item.status || 'Draft')}</span>
        <button class="primary-btn save-contingency" data-id="${escapeHtml(item.id)}" type="button">Save</button>
        <button class="primary-btn print-contingency-detail" data-id="${escapeHtml(item.id)}" type="button">Print / PDF</button>
      </div>
      <header class="mcr-estimate-header">
        <div class="mcr-estimate-title">
          <p>Insurance Roofing Contingency Agreement</p>
          <span>Inspection authorization and conditional contractor selection</span>
        </div>
      </header>
      <form id="contingency-form" class="form-grid" data-contingency-id="${escapeHtml(item.id)}">
        <label class="field-label"><span>Owner name(s)</span><input name="ownerNames" value="${escapeHtml(item.ownerNames || '')}" /></label>
        <label class="field-label"><span>Agreement date</span><input name="agreementDate" type="date" value="${escapeHtml(item.agreementDate || '')}" /></label>
        <label class="field-label"><span>Property address</span><input name="propertyAddress" value="${escapeHtml(item.propertyAddress || '')}" /></label>
        <label class="field-label"><span>City</span><input name="city" value="${escapeHtml(item.city || '')}" /></label>
        <label class="field-label"><span>State</span><input name="state" value="${escapeHtml(item.state || '')}" /></label>
        <label class="field-label"><span>ZIP</span><input name="zip" value="${escapeHtml(item.zip || '')}" /></label>
        <label class="field-label"><span>Inspection date</span><input name="inspectionDate" type="date" value="${escapeHtml(item.inspectionDate || '')}" /></label>
        <label class="field-label"><span>Owner phone</span><input name="ownerPhone" value="${escapeHtml(item.ownerPhone || '')}" /></label>
        <label class="field-label"><span>Owner email</span><input name="ownerEmail" type="email" value="${escapeHtml(item.ownerEmail || '')}" /></label>
        <label class="field-label"><span>Insurance carrier</span><input name="insuranceCarrier" value="${escapeHtml(item.insuranceCarrier || '')}" /></label>
        <label class="field-label"><span>Storm / loss date</span><input name="stormLossDate" type="date" value="${escapeHtml(item.stormLossDate || '')}" /></label>
        <label class="field-label"><span>Claim number</span><input name="claimNumber" value="${escapeHtml(item.claimNumber || '')}" /></label>
        <label class="field-label"><span>Policy number</span><input name="policyNumber" value="${escapeHtml(item.policyNumber || '')}" /></label>
        <label class="field-label"><span>MCR representative</span><input name="representativeName" value="${escapeHtml(item.representativeName || '')}" /></label>
        <label class="field-label"><span>MHIC license</span><input name="representativeLicense" value="${escapeHtml(item.representativeLicense || '')}" /></label>
        <label class="field-label"><span>Representative phone</span><input name="representativePhone" value="${escapeHtml(item.representativePhone || '')}" /></label>
        <label class="field-label"><span>Representative email</span><input name="representativeEmail" type="email" value="${escapeHtml(item.representativeEmail || '')}" /></label>
        <label class="field-label full-width-field"><span>Damage locations / notes</span><textarea name="damageLocationNotes" rows="3">${escapeHtml(item.damageLocationNotes || '')}</textarea></label>
      </form>
      <div class="mcr-estimate-section">
        <h3>Roof slopes</h3>
        <label><input type="checkbox" form="contingency-form" name="slopeFront" ${checked(item.slopeFront)} /> Front</label>
        <label><input type="checkbox" form="contingency-form" name="slopeRear" ${checked(item.slopeRear)} /> Rear</label>
        <label><input type="checkbox" form="contingency-form" name="slopeLeft" ${checked(item.slopeLeft)} /> Left</label>
        <label><input type="checkbox" form="contingency-form" name="slopeRight" ${checked(item.slopeRight)} /> Right</label>
        <label><input type="checkbox" form="contingency-form" name="slopeAll" ${checked(item.slopeAll)} /> All slopes</label>
      </div>
      <div class="mcr-estimate-section">
        <h3>Damaged areas</h3>
        <label><input type="checkbox" form="contingency-form" name="areaMainRoof" ${checked(item.areaMainRoof)} /> Main roof</label>
        <label><input type="checkbox" form="contingency-form" name="areaGarage" ${checked(item.areaGarage)} /> Garage</label>
        <label><input type="checkbox" form="contingency-form" name="areaAddition" ${checked(item.areaAddition)} /> Addition</label>
        <label><input type="checkbox" form="contingency-form" name="areaShed" ${checked(item.areaShed)} /> Shed</label>
        <label><input type="checkbox" form="contingency-form" name="areaInterior" ${checked(item.areaInterior)} /> Interior leak</label>
      </div>
    </div>
  `;
  root.hidden = false;
  root.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function sendContingencyForSignature(contingencyId) {
  const contingency = allContingencies.find((item) => String(item.id) === String(contingencyId));
  if (!contingency) throw new Error('Contingency not found');

  if (contingency.signatureStatus === 'Sent' && contingency.docusignEnvelopeId) {
    const response = await fetch(`/api/contingencies/${contingencyId}/refresh-docusign`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Unable to refresh DocuSign status');
    await loadDashboard();
    alert(`Contingency status: ${data.signatureStatus || data.status || 'Updated'}`);
    return;
  }

  const signerEmail = window.prompt('Owner email', contingency.ownerEmail || '');
  if (!signerEmail) return;
  const signerName = window.prompt('Owner name', contingency.ownerNames || '') || contingency.ownerNames || '';

  const response = await fetch(`/api/contingencies/${contingencyId}/send-docusign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signerEmail: signerEmail.trim(), signerName: signerName.trim() })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Unable to send contingency for signature');

  await loadDashboard();
  alert(`Contingency sent for signature to ${data.signerEmail || signerEmail}`);
}

async function saveContingency(id) {
  const form = document.getElementById('contingency-form');
  if (!form) return;
  const payload = Object.fromEntries(new FormData(form).entries());
  ['slopeFront','slopeRear','slopeLeft','slopeRight','slopeAll','areaMainRoof','areaGarage','areaAddition','areaShed','areaInterior'].forEach((name) => {
    payload[name] = form.elements[name]?.checked || false;
  });
  const response = await fetch(`/api/contingencies/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error('Failed to save contingency');
  await loadDashboard();
}

function printContingency(id) {
  window.open(`/api/contingencies/${id}/pdf`, '_blank');
}

function sendEstimateToCustomer(estimate) {

  const subject = encodeURIComponent(`Estimate: ${estimate.project}`);
  const body = encodeURIComponent(`Hello ${estimate.customer},\n\nYour estimate for ${estimate.project} totals ${money.format(estimate.total || 0)}. I have attached the estimate PDF.\n\nThank you.`);
  const recipient = encodeURIComponent(estimate.email || '');
  window.location.href = `mailto:${recipient}?subject=${subject}&body=${body}`;
}

async function viewEstimate(estimateId) {
  const estimates = await fetchJson('/api/estimates');
  const estimate = estimates.find((item) => String(item.id) === String(estimateId));
  if (estimate) {
    setActiveTab('estimates');
    renderEstimateDetail(estimate);
  }
}

async function convertEstimateToJob(estimateId) {
  const estimates = await fetchJson('/api/estimates');
  const estimate = estimates.find((item) => String(item.id) === String(estimateId));
  if (!estimate) return;

  const response = await fetch(`/api/estimates/${estimateId}/convert-to-job`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  if (!response.ok) throw new Error('Failed to convert estimate to job');

  const job = await response.json();
  await loadDashboard();
  setActiveTab('jobs');
  await editJob(job.id);
}

async function deleteEstimate(estimateId) {
  if (!window.confirm('Delete this estimate permanently?')) return;
  const response = await fetch(`/api/estimates/${estimateId}`, { method: 'DELETE' });
  if (!response.ok) throw new Error('Failed to delete estimate');
  document.getElementById('estimate-detail').hidden = true;
  await loadDashboard();
  setActiveTab('estimates');
}

async function deleteCustomer(customerId) {
  if (!window.confirm('Delete this customer permanently?')) return;
  const response = await fetch(`/api/customers/${customerId}`, { method: 'DELETE' });
  if (!response.ok) throw new Error('Failed to delete customer');
  await loadDashboard();
  setActiveTab('customers');
}

let allCustomers = [];

const monthOrder = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function uniqueCustomerValues(customers, field) {
  return [...new Set(customers.map((customer) => String(customer[field] || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
}

function populateCustomerFilters(customers) {
  const filters = {
    'customer-status-filter': uniqueCustomerValues(customers, 'opportunityStatus'),
    'customer-stage-filter': uniqueCustomerValues(customers, 'opportunityStage'),
    'customer-assignee-filter': uniqueCustomerValues(customers, 'assignee'),
    'customer-month-filter': uniqueCustomerValues(customers, 'sourceMonth').sort((a, b) => monthOrder.indexOf(a) - monthOrder.indexOf(b))
  };

  Object.entries(filters).forEach(([id, values]) => {
    const select = document.getElementById(id);
    if (!select) return;
    const current = select.value;
    const firstLabel = id === 'customer-status-filter' ? 'All statuses'
      : id === 'customer-stage-filter' ? 'All stages'
      : id === 'customer-assignee-filter' ? 'All assignees'
      : 'All months';
    select.innerHTML = `<option value="">${firstLabel}</option>` + values.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
    if (values.includes(current)) select.value = current;
  });
}

function getFilteredCustomers() {
  const search = (document.getElementById('customer-search')?.value || '').toLowerCase().trim();
  const status = document.getElementById('customer-status-filter')?.value || '';
  const stage = document.getElementById('customer-stage-filter')?.value || '';
  const assignee = document.getElementById('customer-assignee-filter')?.value || '';
  const month = document.getElementById('customer-month-filter')?.value || '';
  const sort = document.getElementById('customer-sort')?.value || 'name-asc';

  const filtered = allCustomers.filter((customer) => {
    const searchable = [customer.name, customer.phone, customer.email, customer.address, customer.city, customer.state, customer.zip, customer.notes, customer.assignee, customer.opportunityStatus, customer.opportunityStage]
      .map((value) => String(value || '').toLowerCase()).join(' ');
    if (search && !searchable.includes(search)) return false;
    if (status && customer.opportunityStatus !== status) return false;
    if (stage && customer.opportunityStage !== stage) return false;
    if (assignee && customer.assignee !== assignee) return false;
    if (month && customer.sourceMonth !== month) return false;
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sort === 'name-desc') return String(b.name || '').localeCompare(String(a.name || ''));
    if (sort === 'value-desc') return Number(b.opportunityValue || 0) - Number(a.opportunityValue || 0);
    if (sort === 'value-asc') return Number(a.opportunityValue || 0) - Number(b.opportunityValue || 0);
    if (sort === 'month-desc') return monthOrder.indexOf(String(b.sourceMonth || '')) - monthOrder.indexOf(String(a.sourceMonth || ''));
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

function applyCustomerFilters() {
  const filtered = getFilteredCustomers();
  const meta = document.getElementById('customer-results-meta');
  if (meta) meta.textContent = `${filtered.length} of ${allCustomers.length} customers`;
  renderCustomerCards(filtered);
}

function clearCustomerFilters() {
  document.getElementById('customer-search').value = '';
  ['customer-status-filter','customer-stage-filter','customer-assignee-filter','customer-month-filter'].forEach((id) => {
    document.getElementById(id).value = '';
  });
  document.getElementById('customer-sort').value = 'name-asc';
  applyCustomerFilters();
}

function renderCustomerCards(customers) {
  const root = document.getElementById('customers');
  if (!root) return;

  root.innerHTML = customers
    .map(
      (customer) => {
        const assignedUsers = Array.isArray(customer.assignedUsers) ? customer.assignedUsers : [];
        const assignmentLabel = assignedUsers.length ? assignedUsers.map(escapeHtml).join(', ') : 'Unassigned';
        return `
        <div class="customer-card">
          <strong>${customer.name}</strong>
          <div class="meta">${customer.phone}</div>
          <div class="meta">${customer.email || 'No email'} • ${customer.status}</div>
          <div class="meta">${customer.address || 'No address saved'}${customer.city ? ` • ${customer.city}` : ''}${customer.state ? `, ${customer.state}` : ''}${customer.zip ? ` ${customer.zip}` : ''}</div>
          <div class="meta">${customer.sourceMonth ? `${customer.sourceMonth} spreadsheet` : 'Manual customer'}${customer.assignee ? ` • Assignee: ${escapeHtml(customer.assignee)}` : ''}</div>
          ${customer.opportunityStatus || customer.opportunityStage ? `<div class="meta">${customer.opportunityStatus ? escapeHtml(customer.opportunityStatus) : ''}${customer.opportunityStage ? ` • ${escapeHtml(customer.opportunityStage)}` : ''}</div>` : ''}
          ${customer.opportunityValue ? `<div class="meta"><strong>Opportunity:</strong> ${money.format(customer.opportunityValue)}</div>` : ''}
          <div class="meta"><strong>Assigned users:</strong> ${assignmentLabel}</div>
          <button class="secondary-btn edit-customer" data-id="${customer.id}" type="button">Edit</button>
          <button class="danger-btn delete-customer" data-id="${customer.id}" type="button">Delete</button>
        </div>
      `;
      }
    )
    .join('');
}

function renderReports(report) {
  const root = document.getElementById('reports');
  if (!root) return;

  const reportCards = [
    { title: 'Leads', value: String(report.leads) },
    { title: 'Jobs', value: String(report.jobs) },
    { title: 'Pipeline value', value: money.format(report.pipelineValue) },
    { title: 'Job revenue', value: money.format(report.jobRevenue) },
    { title: 'Estimates', value: String(report.estimates) },
    { title: 'Estimate value', value: money.format(report.estimateValue) },
    { title: 'Customers added', value: String(report.customers) },
    { title: 'Win rate', value: `${report.winRate}%` }
  ];

  root.innerHTML = reportCards
    .map(
      (card) => `
        <div class="report-card">
          <strong>${card.title}</strong>
          <div class="meta">${card.value}</div>
        </div>
      `
    )
    .join('') + `
      <div class="activity-panel">
        <div class="panel-header">
          <h3>User activity</h3>
          <span>${report.activity.length} actions</span>
        </div>
        <div class="activity-summary">
          ${Object.entries(report.userActivity).map(([user, count]) => `<span class="badge">${user}: ${count}</span>`).join('') || '<span class="meta">No activity in this range</span>'}
        </div>
        <div class="activity-list">
          ${report.activity.slice(0, 20).map((event) => `
            <div class="activity-row">
              <div>
                <strong>${event.username}</strong>
                <div class="meta">${event.action} ${event.recordType}: ${event.recordName}</div>
              </div>
              <time class="meta">${new Date(event.createdAt).toLocaleString()}</time>
            </div>
          `).join('') || '<div class="meta">No user activity recorded yet</div>'}
        </div>
      </div>
    ` + `
      <div class="report-breakdown">
        ${renderReportBreakdown('Lead pipeline', report.leadBreakdown, 'leads')}
        ${renderReportBreakdown('Job status', report.jobBreakdown, 'jobs')}
        ${renderReportBreakdown('Estimate status', report.estimateBreakdown, 'estimates')}
      </div>
    `;
}

function renderReportBreakdown(title, groups, type) {
  const rows = Object.entries(groups).map(([status, data]) => `
    <div class="breakdown-row">
      <div><strong>${status}</strong><div class="meta">${data.count} ${type}</div></div>
      <strong>${money.format(data.value)}</strong>
    </div>
  `).join('');

  return `
    <div class="breakdown-card">
      <h3>${title}</h3>
      ${rows || '<div class="meta">No records in this range</div>'}
    </div>
  `;
}

async function loadDashboard() {
  try {
    const [overview, leads, jobs, estimates, contracts, contingencies, users] = await Promise.all([
      fetchJson('/api/overview'),
      fetchJson('/api/leads'),
      fetchJson('/api/jobs'),
      fetchJson('/api/estimates'),
      fetchJson('/api/contracts'),
      fetchJson('/api/contingencies'),
      fetchJson('/api/users')
    ]);

    renderOverview(overview);
    pipelineLeads = leads;
    renderPipeline();
    renderJobs(jobs);
    renderEstimates(estimates);
    renderEstimateOverview(estimates);
    renderLeads(leads, 'lead-list-full');
    renderJobs(jobs, 'job-list-full');
    renderEstimates(estimates, 'estimate-list-full');
    renderContracts(contracts);
    renderContingencies(contingencies);
    const report = await fetchJson('/api/reports');
    renderReports(report);
    applyPermissions(currentRole);
  } catch (error) {
    console.error('Unable to load CRM data', error);
  }
}

async function saveCustomer(form) {
  const payload = Object.fromEntries(new FormData(form).entries());
  payload.assignedUsers = [...form.elements.assignedUsers.selectedOptions].map((option) => option.value);
  const id = form.dataset.customerId;
  const response = await fetch(id ? `/api/customers/${id}` : '/api/customers', {
    method: id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error('Failed to save customer');
  form.reset();
  [...form.elements.assignedUsers.options].forEach((option) => { option.selected = false; });
  delete form.dataset.customerId;
  document.getElementById('customer-form-title').textContent = 'Add customer';
  document.getElementById('customer-form-submit').textContent = 'Save customer';
  await loadDashboard();
}

async function runReport() {
  const from = document.getElementById('report-from').value;
  const to = document.getElementById('report-to').value;
  const label = document.getElementById('report-range-label');

  if (from && to && from > to) {
    label.textContent = 'Start date must be before end date';
    return;
  }

  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const report = await fetchJson(`/api/reports?${params.toString()}`);
  renderReports(report);
  label.textContent = from || to ? `${from || 'Beginning'} to ${to || 'Today'}` : 'All time';
}

async function handleLeadSubmit(form, endpoint = '/api/leads') {
  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  payload.stage = normalizeLeadStage(payload.stage);

  const leadId = form.dataset.leadId;
  const response = await fetch(leadId ? `/api/leads/${leadId}` : endpoint, {
    method: leadId ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error('Failed to save lead');
  }

  form.reset();
  delete form.dataset.leadId;
  document.querySelectorAll('.lead-form-title').forEach((title) => { title.textContent = 'Add lead'; });
  document.querySelectorAll('.lead-form-submit').forEach((button) => { button.textContent = 'Save lead'; });
  await loadDashboard();
}

async function editLead(leadId) {
  const leads = await fetchJson('/api/leads');
  const lead = leads.find((item) => String(item.id) === String(leadId));
  if (!lead) return;

  setActiveTab('leads');
  const form = document.getElementById('lead-form-full');
  form.dataset.leadId = lead.id;
  ['customer', 'phone', 'email', 'address', 'city', 'state', 'zip', 'source', 'sourceMonth', 'assignee', 'projectType', 'roofType', 'roofSize', 'roofPitch', 'followUpDate', 'nextActionDate', 'value', 'status', 'notes'].forEach((field) => {
    form.elements[field].value = lead[field] ?? '';
  });
  form.elements.nextAction.value = lead.nextAction || 'Follow up';
  form.elements.stage.value = normalizeLeadStage(lead.stage);
  document.getElementById('lead-form-full').scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.querySelector('#leads-panel .lead-form-title').textContent = 'Edit lead';
  document.querySelector('#leads-panel .lead-form-submit').textContent = 'Update lead';
}

async function deleteLead(leadId) {
  if (!window.confirm('Delete this lead permanently?')) return;
  const response = await fetch(`/api/leads/${leadId}`, { method: 'DELETE' });
  if (!response.ok) throw new Error('Failed to delete lead');
  await loadDashboard();
  setActiveTab('leads');
}

async function handleJobSubmit(form) {
  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  const jobId = form.dataset.jobId;

  const response = await fetch(jobId ? `/api/jobs/${jobId}` : '/api/jobs', {
    method: jobId ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error('Failed to save job');
  }

  form.reset();
  delete form.dataset.jobId;
  document.getElementById('job-form-title').textContent = 'Add job';
  document.getElementById('job-form-submit').textContent = 'Save job';
  await loadDashboard();
}

async function editJob(jobId) {
  const jobs = await fetchJson('/api/jobs');
  const job = jobs.find((item) => String(item.id) === String(jobId));
  if (!job) return;

  setActiveTab('jobs');
  const form = document.getElementById('job-form');
  form.dataset.jobId = job.id;
  ['customer', 'phone', 'email', 'address', 'type', 'scope', 'materials', 'value', 'status', 'crew', 'nextMilestone', 'scheduledDate', 'completionDate', 'notes'].forEach((field) => {
    form.elements[field].value = job[field] ?? '';
  });
  document.getElementById('job-form-title').textContent = 'Edit job';
  document.getElementById('job-form-submit').textContent = 'Update job';
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function deleteJob(jobId) {
  if (!window.confirm('Delete this job permanently?')) return;
  const response = await fetch(`/api/jobs/${jobId}`, { method: 'DELETE' });
  if (!response.ok) throw new Error('Failed to delete job');
  await loadDashboard();
  setActiveTab('jobs');
}

function startNewJob() {
  setActiveTab('jobs');
  const form = document.getElementById('job-form');
  form.reset();
  delete form.dataset.jobId;
  document.getElementById('job-form-title').textContent = 'Add job';
  document.getElementById('job-form-submit').textContent = 'Save job';
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function handleEstimateSubmit(form) {
  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  payload.lineItems = [...form.querySelectorAll('.line-item')].map((row) => ({
    category: row.querySelector('[name="category"]').value,
    description: row.querySelector('[name="description"]').value,
    quantity: row.querySelector('[name="quantity"]').value,
    unitPrice: row.querySelector('[name="unitPrice"]').value,
    materialCost: row.querySelector('[name="materialCost"]').value,
    laborCost: row.querySelector('[name="laborCost"]').value,
    notes: row.querySelector('[name="notes"]').value
  }));

  const estimateId = form.dataset.estimateId;
  const response = await fetch(estimateId ? `/api/estimates/${estimateId}` : '/api/estimates', {
    method: estimateId ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error('Failed to save estimate');
  }

  form.reset();
  delete form.dataset.estimateId;
  document.getElementById('estimate-form-title').textContent = 'Create estimate';
  document.getElementById('estimate-form-submit').textContent = 'Create estimate';
  resetEstimateLineItems();
  await loadDashboard();
}

function resetEstimateLineItems() {
  const items = document.getElementById('estimate-line-items');
  if (!items) return;
  items.innerHTML = `
    <div class="line-item">
      <select name="category" aria-label="Item category">
        <option value="General">General</option>
        <option value="Materials">Materials</option>
        <option value="Labor">Labor</option>
        <option value="Tear-off">Tear-off</option>
        <option value="Disposal">Disposal</option>
      </select>
      <input name="description" placeholder="Description" required />
      <input name="quantity" type="number" min="0" step="0.01" value="1" placeholder="Qty" aria-label="Quantity" required />
      <input name="unitPrice" type="number" min="0" step="0.01" placeholder="Unit price" aria-label="Unit price" required />
      <input name="materialCost" type="number" min="0" step="0.01" value="0" placeholder="Material cost" aria-label="Material cost" />
      <input name="laborCost" type="number" min="0" step="0.01" value="0" placeholder="Labor cost" aria-label="Labor cost" />
      <input name="notes" placeholder="Notes" aria-label="Line item notes" />
      <button class="icon-btn remove-line-item" type="button" aria-label="Remove line item">Remove</button>
    </div>
  `;
  updateEstimateTotal();
}

async function editEstimate(estimateId) {
  const estimates = await fetchJson('/api/estimates');
  const estimate = estimates.find((item) => String(item.id) === String(estimateId));
  if (!estimate) return;

  setActiveTab('estimates');
  const form = document.getElementById('estimate-form');
  form.dataset.estimateId = estimate.id;
  ['customer', 'phone', 'email', 'project', 'docNo', 'coClient', 'mailingAddress', 'repName', 'repPhone', 'repEmail', 'repLicense', 'propertyAddress', 'roofType', 'roofArea', 'roofPitch', 'existingLayers', 'stories', 'warranty', 'validUntil', 'status', 'scope', 'materialsSelections', 'allowances', 'ownerItems', 'exclusions', 'options', 'startDate', 'endDate', 'duration', 'scheduleNotes', 'permitTerms', 'paymentTerms', 'deposit', 'progressPayment', 'progressTrigger', 'finalPayment', 'finalTrigger', 'warrantyYears', 'estimateNotes', 'discount', 'taxRate', 'notes'].forEach((field) => {
    form.elements[field].value = estimate[field] ?? '';
  });
  const items = document.getElementById('estimate-line-items');
  items.innerHTML = '';
  (estimate.lineItems || []).forEach((item) => {
    addEstimateLineItem();
    const row = items.lastElementChild;
    row.querySelector('[name="category"]').value = item.category || 'General';
    row.querySelector('[name="description"]').value = item.description;
    row.querySelector('[name="quantity"]').value = item.quantity;
    row.querySelector('[name="unitPrice"]').value = item.unitPrice;
    row.querySelector('[name="materialCost"]').value = item.materialCost ?? 0;
    row.querySelector('[name="laborCost"]').value = item.laborCost ?? 0;
    row.querySelector('[name="notes"]').value = item.notes || '';
  });
  if (!items.children.length) addEstimateLineItem();
  updateEstimateTotal();
  document.getElementById('estimate-form-title').textContent = 'Edit estimate';
  document.getElementById('estimate-form-submit').textContent = 'Update estimate';
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

function updateEstimateTotal() {
  const form = document.getElementById('estimate-form');
  const preview = document.getElementById('estimate-total-preview');
  if (!form || !preview) return;

  const subtotal = [...form.querySelectorAll('.line-item')].reduce((sum, row) => {
    const quantity = Number(row.querySelector('[name="quantity"]').value) || 0;
    const unitPrice = Number(row.querySelector('[name="unitPrice"]').value) || 0;
    return sum + quantity * unitPrice;
  }, 0);
  const discount = Number(form.elements.discount.value) || 0;
  const taxRate = Number(form.elements.taxRate.value) || 0;
  const { total } = calculateEstimateTotals(subtotal, discount, taxRate);
  preview.textContent = `Total ${money.format(total)}`;
}

function addEstimateLineItem() {
  const items = document.getElementById('estimate-line-items');
  const row = document.createElement('div');
  row.className = 'line-item';
  row.innerHTML = `
    <select name="category" aria-label="Item category">
      <option value="General">General</option>
      <option value="Materials">Materials</option>
      <option value="Labor">Labor</option>
      <option value="Tear-off">Tear-off</option>
      <option value="Disposal">Disposal</option>
    </select>
    <input name="description" placeholder="Description" required />
    <input name="quantity" type="number" min="0" step="0.01" value="1" placeholder="Qty" aria-label="Quantity" required />
    <input name="unitPrice" type="number" min="0" step="0.01" placeholder="Unit price" aria-label="Unit price" required />
    <input name="materialCost" type="number" min="0" step="0.01" value="0" placeholder="Material cost" aria-label="Material cost" />
    <input name="laborCost" type="number" min="0" step="0.01" value="0" placeholder="Labor cost" aria-label="Labor cost" />
    <input name="notes" placeholder="Notes" aria-label="Line item notes" />
    <button class="icon-btn remove-line-item" type="button" aria-label="Remove line item">Remove</button>
  `;
  items.appendChild(row);
  updateEstimateTotal();
}

const navButtons = document.querySelectorAll('.nav-item');
const panels = document.querySelectorAll('.tab-panel');
const pageTitle = document.getElementById('page-title');

const titles = {
  dashboard: 'Operations dashboard',
  leads: 'Lead management',
  jobs: 'Job tracking',
  estimates: 'Estimate center',
  contracts: 'Contract center',
  contingencies: 'Insurance contingency forms',
  customers: 'Customer directory',
  reports: 'Reporting dashboard'
};

function setActiveTab(tabName) {
  navButtons.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
  panels.forEach((panel) => panel.classList.toggle('active', panel.id === `${tabName}-panel`));
  pageTitle.textContent = titles[tabName] || 'Operations dashboard';
}

navButtons.forEach((button) => {
  button.addEventListener('click', () => setActiveTab(button.dataset.tab));
});

document.getElementById('brand-home')?.addEventListener('click', () => setActiveTab('dashboard'));

document.getElementById('lead-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await handleLeadSubmit(event.target);
});

document.getElementById('lead-form-full').addEventListener('submit', async (event) => {
  event.preventDefault();
  await handleLeadSubmit(event.target);
  setActiveTab('leads');
});

document.querySelectorAll('.table-list, #lead-pipeline, #lead-list-full').forEach((list) => {
  list.addEventListener('click', async (event) => {
    const button = event.target.closest('.edit-lead');
    if (button) editLead(button.dataset.id);
    const deleteButton = event.target.closest('.delete-lead');
    if (deleteButton) deleteLead(deleteButton.dataset.id);
  });
});

document.getElementById('pipeline-search').addEventListener('input', renderPipeline);
document.getElementById('pipeline-sort').addEventListener('change', renderPipeline);
document.getElementById('pipeline-new-lead').addEventListener('click', () => {
  const form = document.getElementById('lead-form-full');
  form.reset();
  delete form.dataset.leadId;
  document.querySelector('#leads-panel .lead-form-title').textContent = 'Add lead';
  document.querySelector('#leads-panel .lead-form-submit').textContent = 'Save lead';
  setActiveTab('leads');
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  form.elements.customer.focus();
});

document.getElementById('job-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await handleJobSubmit(event.target);
  setActiveTab('jobs');
});
document.getElementById('create-job-action')?.addEventListener('click', startNewJob);

document.querySelectorAll('.jobs-list').forEach((list) => {
  list.addEventListener('click', (event) => {
    const button = event.target.closest('.edit-job');
    if (button) editJob(button.dataset.id);
    const deleteButton = event.target.closest('.delete-job');
    if (deleteButton) deleteJob(deleteButton.dataset.id);
  });
});

document.getElementById('estimate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await handleEstimateSubmit(event.target);
  setActiveTab('estimates');
});

document.getElementById('add-line-item')?.addEventListener('click', addEstimateLineItem);
document.getElementById('estimate-line-items')?.addEventListener('click', (event) => {
  if (!event.target.classList.contains('remove-line-item')) return;
  const rows = document.querySelectorAll('#estimate-line-items .line-item');
  if (rows.length > 1) event.target.closest('.line-item').remove();
  updateEstimateTotal();
});
document.getElementById('estimate-form')?.addEventListener('input', updateEstimateTotal);
document.getElementById('run-report')?.addEventListener('click', runReport);
['lead-search','lead-stage-filter','lead-status-filter','lead-sort'].forEach((id) => {
  document.getElementById(id)?.addEventListener(id === 'lead-search' ? 'input' : 'change', applyLeadFilters);
});
document.getElementById('clear-lead-filters')?.addEventListener('click', clearLeadFilters);

['customer-search','customer-status-filter','customer-stage-filter','customer-assignee-filter','customer-month-filter','customer-sort'].forEach((id) => {
  document.getElementById(id)?.addEventListener(id === 'customer-search' ? 'input' : 'change', applyCustomerFilters);
});
document.getElementById('clear-customer-filters')?.addEventListener('click', clearCustomerFilters);

document.querySelectorAll('.estimate-list').forEach((list) => {
  list.addEventListener('click', (event) => {
    const button = event.target.closest('.view-estimate');
    if (button) viewEstimate(button.dataset.id);
    const editButton = event.target.closest('.edit-estimate');
    if (editButton) editEstimate(editButton.dataset.id);
    const deleteButton = event.target.closest('.delete-estimate');
    if (deleteButton) deleteEstimate(deleteButton.dataset.id);
  });
});
document.getElementById('estimate-detail')?.addEventListener('click', (event) => {
  if (event.target.closest('.print-estimate')) window.print();
  if (event.target.closest('.email-estimate')) {
    const estimateId = event.target.closest('.estimate-detail-panel').querySelector('.convert-estimate').dataset.id;
    fetchJson('/api/estimates').then((estimates) => {
      const estimate = estimates.find((item) => String(item.id) === String(estimateId));
      if (estimate) sendEstimateToCustomer(estimate);
    });
  }
  const convertButton = event.target.closest('.convert-estimate');
  if (convertButton) convertEstimateToJob(convertButton.dataset.id);
  const createContractButton = event.target.closest('.create-contract');
  if (createContractButton) {
    createContractFromEstimate(createContractButton.dataset.id).catch((error) => alert(error.message));
  }
});
document.getElementById('contract-search')?.addEventListener('input', applyContractFilters);
document.getElementById('contract-status-filter')?.addEventListener('change', applyContractFilters);
document.getElementById('clear-contract-filters')?.addEventListener('click', clearContractFilters);
async function sendContractForSignature(contractId) {
  const contract = allContracts.find((item) => String(item.id) === String(contractId));
  if (!contract) throw new Error('Contract not found');

  if (contract.signatureStatus === 'Sent' && contract.docusignEnvelopeId) {
    const response = await fetch(`/api/contracts/${contractId}/refresh-docusign`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Unable to refresh DocuSign status');
    await loadDashboard();
    alert(`Contract status: ${data.signatureStatus || data.status || 'Updated'}`);
    return;
  }

  const signerEmail = window.prompt('Customer email', contract.email || '');
  if (!signerEmail) return;
  const signerName = window.prompt('Customer name', contract.customer || '') || contract.customer || '';

  const response = await fetch(`/api/contracts/${contractId}/send-docusign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signerEmail: signerEmail.trim(), signerName: signerName.trim() })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Unable to send contract for signature');

  await loadDashboard();
  alert(`Contract sent for signature to ${data.signerEmail || signerEmail}`);
}

document.getElementById('new-contingency')?.addEventListener('click', () => createContingency().catch((error) => alert(error.message)));
document.getElementById('contingency-search')?.addEventListener('input', applyContingencyFilters);
document.getElementById('contingency-status-filter')?.addEventListener('change', applyContingencyFilters);
document.getElementById('clear-contingency-filters')?.addEventListener('click', clearContingencyFilters);
document.getElementById('contingencies-list')?.addEventListener('click', async (event) => {
  const viewButton = event.target.closest('.view-contingency');
  if (viewButton) viewContingency(viewButton.dataset.id);
  const printButton = event.target.closest('.print-contingency');
  if (printButton) printContingency(printButton.dataset.id);
  const sendButton = event.target.closest('.send-contingency-docusign');
  if (sendButton) sendContingencyForSignature(sendButton.dataset.id).catch((error) => alert(error.message));
  const deleteButton = event.target.closest('.delete-contingency');
  if (deleteButton && window.confirm('Delete this contingency?')) {
    const response = await fetch(`/api/contingencies/${deleteButton.dataset.id}`, { method: 'DELETE' });
    if (response.ok) await loadDashboard();
  }
});
document.getElementById('contingency-detail')?.addEventListener('click', async (event) => {
  const saveButton = event.target.closest('.save-contingency');
  if (saveButton) {
    try {
      await saveContingency(saveButton.dataset.id);
      alert('Contingency saved');
    } catch (error) {
      alert(error.message);
    }
  }
  const printButton = event.target.closest('.print-contingency-detail');
  if (printButton) printContingency(printButton.dataset.id);
  const sendButton = event.target.closest('.send-contingency-docusign');
  if (sendButton) sendContingencyForSignature(sendButton.dataset.id).catch((error) => alert(error.message));
});

document.getElementById('contracts-list')?.addEventListener('click', async (event) => {
  const viewButton = event.target.closest('.view-contract');
  if (viewButton) viewContract(viewButton.dataset.id);
  const printButton = event.target.closest('.print-contract');
  if (printButton) printContract(printButton.dataset.id);
  const sendButton = event.target.closest('.send-contract-docusign');
  if (sendButton) {
    sendContractForSignature(sendButton.dataset.id).catch((error) => alert(error.message));
  }
  const deleteButton = event.target.closest('.delete-contract');
  if (deleteButton && window.confirm('Delete this contract?')) {
    const response = await fetch(`/api/contracts/${deleteButton.dataset.id}`, { method: 'DELETE' });
    if (response.ok) await loadDashboard();
  }
});
document.getElementById('contract-detail')?.addEventListener('click', (event) => {
  const printButton = event.target.closest('.print-contract-detail');
  if (printButton) printContract(printButton.dataset.id);
  const sendButton = event.target.closest('.send-contract-docusign');
  if (sendButton) {
    sendContractForSignature(sendButton.dataset.id).catch((error) => alert(error.message));
  }
});

document.getElementById('customer-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveCustomer(event.target);
});
document.getElementById('customers')?.addEventListener('click', async (event) => {
  const deleteButton = event.target.closest('.delete-customer');
  if (deleteButton) {
    await deleteCustomer(deleteButton.dataset.id);
    return;
  }
  const button = event.target.closest('.edit-customer');
  if (!button) return;
  const customer = await fetchJson('/api/customers');
  const selected = customer.find((item) => String(item.id) === button.dataset.id);
  if (!selected) return;
  const form = document.getElementById('customer-form');
  form.dataset.customerId = selected.id;
  ['name', 'phone', 'email', 'address', 'city', 'state', 'zip', 'notes', 'status', 'assignee', 'opportunityStatus', 'opportunityStage', 'opportunityLastModified', 'opportunityValue', 'dateCreated', 'sourceMonth', 'sourceWorkbook'].forEach((field) => {
    form.elements[field].value = selected[field] || '';
  });
  const assignedUsers = new Set(Array.isArray(selected.assignedUsers) ? selected.assignedUsers : []);
  [...form.elements.assignedUsers.options].forEach((option) => {
    option.selected = assignedUsers.has(option.value);
  });
  document.getElementById('customer-form-title').textContent = 'Edit customer';
  document.getElementById('customer-form-submit').textContent = 'Update customer';
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

async function initializeAuth() {
  const loginScreen = document.getElementById('login-screen');
  const appShell = document.querySelector('.app-shell');
  const loginForm = document.getElementById('login-form');
  const loginError = document.getElementById('login-error');

  try {
    const response = await fetch('/api/auth/me');
    if (response.ok) {
      const user = await response.json();
      loginScreen.hidden = true;
      appShell.hidden = false;
      applyPermissions(user.role);
      setActiveTab('dashboard');
      await loadDashboard();
    }
  } catch (error) {
    loginError.textContent = 'Unable to connect to the CRM';
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginError.textContent = '';
    const payload = Object.fromEntries(new FormData(loginForm).entries());
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      loginError.textContent = 'Invalid username or password';
      return;
    }

    const user = await response.json();
    loginForm.reset();
    loginScreen.hidden = true;
    appShell.hidden = false;
    applyPermissions(user.role);
    setActiveTab('dashboard');
    await loadDashboard();
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    appShell.hidden = true;
    loginScreen.hidden = false;
  });
}

function applyPermissions(role) {
  const isViewer = role === 'viewer';
  currentRole = role;
  document.getElementById('viewer-notice').hidden = !isViewer;
  document.querySelectorAll('.form-panel, .edit-lead, .edit-job, .edit-estimate, .create-lead-action, .create-job-action, .delete-lead, .delete-job, .delete-customer, .delete-estimate, .convert-estimate, .email-estimate').forEach((element) => {
    element.hidden = isViewer;
  });
}

document.querySelector('.app-shell').hidden = true;
initializeAuth();
