const $ = (selector) => document.querySelector(selector);
let latestResult = null;
let pendingSearch = null;
let selectedPremisesIds = new Set();
let manualPremisesIds = new Set();
let manualCandidateSelectionIds = new Set();
let selectionEditing = false;
let enrichedRecordTemplate = null;

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function setStatus(message = "", error = false) {
  const target = $("#search-status");
  target.textContent = message;
  target.classList.toggle("error", error);
}
function setBusy(busy) {
  const button = $("#search-button");
  button.disabled = busy;
  button.textContent = busy ? "Searching…" : "Search →";
}
async function api(path) {
  let response;
  let data = {};
  try {
    response = await fetch(path, { headers: { Accept: "application/json" } });
    data = await response.json().catch(() => ({}));
  } catch (cause) {
    const error = new Error("The application could not reach its server. Check your connection and try again.");
    error.cause = cause;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (HTTP ${response.status}).`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}
function showSearchErrorDetails(error) {
  const target = $("#search-error-details");
  const requests = error?.data?.requestActivity || [];
  if (!requests.length) {
    target.classList.add("hidden");
    target.innerHTML = "";
    return;
  }
  target.classList.remove("hidden");
  target.innerHTML = `<details><summary>Technical details (${requests.length} request attempt${requests.length === 1 ? "" : "s"})</summary>${requests.map((item) => `<div class="search-error-request"><strong>${escapeHtml(item.source)} · ${escapeHtml(item.operation)}</strong><span>HTTP ${escapeHtml(item.status ?? "No response")} · ${formatDuration(item.durationMs)}${item.attempt ? ` · Attempt ${item.attempt}` : ""}</span><p>${escapeHtml(item.error || "Request completed")}</p><small>${escapeHtml(item.endpoint)} · ${escapeHtml(JSON.stringify(item.parameters || {}))}</small></div>`).join("")}</details>`;
}
function companyAddress(address = {}) {
  return [address.premises, address.address_line_1, address.address_line_2, address.locality, address.region, address.postal_code].filter(Boolean).join(", ");
}
function pretty(value) { return escapeHtml(JSON.stringify(value, null, 2)); }
function formatDuration(ms) { return `${Number(ms || 0).toLocaleString()} ms`; }
function ratingLabel(e) {
  return e.SchemeType === "FHIS" ? `FHIS · ${e.RatingValue || "Not supplied"}` : `${e.SchemeType || "Food hygiene"} · ${e.RatingValue || "Not supplied"}`;
}

$("#search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = $("#company-query").value.trim();
  const tradingName = $("#trading-name").value.trim();
  const postcode = $("#postcode").value.trim();
  if (!query) { setStatus("Enter a company name or Companies House registration number.", true); return; }
  if (query.length < 2) { setStatus("Enter at least 2 characters for the company name or number.", true); return; }
  latestResult = null;
  pendingSearch = null;
  selectedPremisesIds = new Set();
  manualPremisesIds = new Set();
  manualCandidateSelectionIds = new Set();
  selectionEditing = false;
  enrichedRecordTemplate = null;
  $("#company-choices").classList.add("hidden");
  $("#search-error-details").classList.add("hidden");
  $("#search-error-details").innerHTML = "";
  $("#results").classList.add("hidden");
  clearGeneratedRecord();
  setStatus("Searching Companies House…");
  setBusy(true);
  try {
    const companySearch = await api(`/api/search?q=${encodeURIComponent(query)}`);
    const items = companySearch.items || [];
    if (!items.length) { setStatus("No Companies House companies were found. Check the company name or registration number.", true); return; }
    pendingSearch = { query, tradingName, postcode, items, requestActivity: companySearch.requestActivity || [] };
    if (items.length > 1) {
      renderCompanyChoices(items);
      setStatus(`${items.length} Companies House results found. Select the correct legal entity to continue.`);
    } else {
      await runSelectedCompany(items[0]);
    }
  } catch (error) {
    setStatus(error.message, true);
    showSearchErrorDetails(error);
  }
  finally { setBusy(false); }
});

function renderCompanyChoices(items) {
  const root = $("#company-choices");
  root.classList.remove("hidden");
  root.innerHTML = `<div class="section-heading"><div><p class="eyebrow">COMPANIES HOUSE SEARCH</p><h2>Select the correct legal entity</h2><p class="section-copy">Choose the company to enrich. Check the company number, registered office and status before continuing.</p></div><span class="result-total">${items.length} results</span></div>${items.map((item, index) => {
    const name = item.title || item.company_name || "Unnamed company";
    const status = item.company_status || "Status unknown";
    const dissolved = status.toLowerCase() === "dissolved";
    const address = item.address || item.registered_office_address || {};
    return `<article class="company-choice"><div><strong>${escapeHtml(name)}</strong><div class="address">${escapeHtml(item.company_number || "")} · ${escapeHtml(companyAddress(address) || "Registered office not supplied")}</div><span class="pill ${dissolved ? "bad" : status.toLowerCase() === "active" ? "strong" : "muted"}">${escapeHtml(status)}${dissolved ? " · Dissolved" : ""}</span></div><button type="button" class="choose-company" data-index="${index}">Select company</button></article>`;
  }).join("")}`;
  root.querySelectorAll(".choose-company").forEach((button) => button.addEventListener("click", async () => {
    const selected = pendingSearch?.items[Number(button.dataset.index)];
    if (!selected) return;
    root.classList.add("hidden");
    setBusy(true);
    try { await runSelectedCompany(selected); }
    catch (error) { setStatus(error.message, true); }
    finally { setBusy(false); }
  }));
}

async function runSelectedCompany(selected) {
  if (!pendingSearch) return;
  setStatus(`Retrieving company profile, charges and food hygiene premises for ${selected.title || selected.company_name}…`);
  const params = new URLSearchParams({ companyNumber: selected.company_number });
  if (pendingSearch.tradingName) params.set("tradingName", pendingSearch.tradingName);
  if (pendingSearch.postcode) params.set("postcode", pendingSearch.postcode);
  const result = await api(`/api/check?${params.toString()}`);
  result.companySearchResults = pendingSearch.items;
  result.companySearchQuery = pendingSearch.query;
  result.searchDirection = "company_first";
  result.requestActivity = [...pendingSearch.requestActivity, ...(result.requestActivity || [])];
  result.matchingSteps = [
    `Companies House search for "${pendingSearch.query}" returned ${pendingSearch.items.length} candidate company record(s).`,
    `Selected legal entity: ${selected.title || selected.company_name} (${selected.company_number}).`,
    ...(result.matchingSteps || [])
  ];
  latestResult = result;
  renderResults(result);
  const count = result.premises?.length ?? 0;
  setStatus(`Search complete. ${count} relevant premises candidate${count === 1 ? "" : "s"} found. Review the business view and matching evidence.`);
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach((tab) => {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".tab-view").forEach((view) => view.classList.toggle("hidden", view.id !== `view-${name}`));
}
document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => switchTab(tab.dataset.tab)));

$("#view-json-button").addEventListener("click", () => $("#enriched-json").classList.toggle("hidden"));
$("#export-button").addEventListener("click", () => {
  if (!latestResult?.enrichedBusiness) return;
  const blob = new Blob([JSON.stringify(latestResult.enrichedBusiness, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${latestResult.company?.company_number || "premises-search"}-enriched-business.json`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
});

function clearGeneratedRecord() {
  $("#enriched-section").classList.add("hidden");
  $("#enriched-json").classList.add("hidden");
  $("#enriched-json").textContent = "";
  $("#enriched-summary").innerHTML = "";
  $("#view-json-button").textContent = "View JSON";
  if (latestResult) latestResult.enrichedBusiness = null;
}

function renderResults(data) {
  $("#results").classList.remove("hidden");
  $("#api-count").textContent = data.requestActivity?.length ?? 0;
  $("#candidate-count").textContent = data.matchingCandidates?.length ?? data.premises?.length ?? 0;
  enrichedRecordTemplate = data.enrichedBusiness ? structuredClone(data.enrichedBusiness) : null;
  manualPremisesIds = new Set();
  manualCandidateSelectionIds = new Set();
  selectedPremisesIds = new Set((data.premises || []).filter((item) => item.selected).map((item) => String(item.establishment?.FHRSID ?? "")));
  if ((data.premises || []).length === 1 && selectedPremisesIds.size === 0) {
    selectedPremisesIds.add(String(data.premises[0].establishment?.FHRSID ?? ""));
  }
  selectionEditing = false;
  clearGeneratedRecord();
  renderBusinessView(data);
  renderApiInspector(data);
  renderMatchingView(data);
  switchTab("business");
}

function renderBusinessView(data) {
  const root = $("#view-business");
  const company = data.company || null;
  const relevant = getReviewPremises(data);
  const automatedRelevantCount = (data.premises || []).length;
  const warnings = (data.warnings || []).map((warning) => `<li>${escapeHtml(warning)}</li>`).join("");
  const warningBlock = warnings ? `<div class="notice notice-warning"><strong>Data retrieval notes</strong><ul>${warnings}</ul></div>` : "";
  const selectionNotice = relevant.length
    ? `<div class="notice notice-warning"><strong>Review before confirming.</strong> Check the evidence below and confirm which premises are associated with this legal entity. A potential association is not proof of operation.</div>`
    : "";
  const dissolved = String(company?.company_status || "").toLowerCase() === "dissolved";
  const sicHtml = (data.sicCodeDetails || []).length ? `<section class="subsection"><h3>Standard Industrial Classification (SIC)</h3><div class="property-list">${data.sicCodeDetails.map((sic) => `<div class="property-item"><strong>${escapeHtml(sic.code)}</strong><small>${escapeHtml(sic.description)}</small></div>`).join("")}</div></section>` : "";
  let companyHtml = company ? `<article class="company-card business-summary"><div class="company-card-head"><div><p class="eyebrow">COMPANIES HOUSE</p><h2>${escapeHtml(company.company_name || "Company")}</h2><div class="address">Registered office: ${escapeHtml(companyAddress(company.registered_office_address) || "Not supplied")}</div></div><span class="pill ${dissolved ? "bad" : "strong"}">${escapeHtml(company.company_status || "Status unknown")}${dissolved ? " · Dissolved" : ""}</span></div>${dissolved ? `<div class="notice notice-warning"><strong>This company is dissolved.</strong> Its historic Companies House record is shown for identification; do not assume it is a current trading entity.</div>` : ""}<div class="meta-grid"><span>Company number<br><b>${escapeHtml(company.company_number || "Not supplied")}</b></span><span>Incorporated<br><b>${escapeHtml(company.date_of_creation || "Not supplied")}</b></span><span>Charges recorded<br><b>${Number(data.charges?.total_count || 0)}</b></span><span>Premises for review<br><b>${relevant.length}</b></span></div></article>${sicHtml}` :
    `<article class="company-card"><p class="eyebrow">COMPANIES HOUSE</p><h2>No company identified yet</h2><p class="section-copy">The search started from an establishment/trading name. The FSA does not provide a Companies House number or a definitive operator-to-company link, so a matching legal entity cannot be asserted from the available APIs alone.</p></article>`;
  let premisesHtml = relevant.length ? relevant.map((result) => {
    const e = result.establishment || {};
    const m = result.match || {};
    const isManual = manualPremisesIds.has(String(e.FHRSID ?? ""));
    const pillClass = m.assessmentKey === "potential_association" ? "strong" : "weak";
    return `<article class="company-card"><div class="company-card-head"><div><h3>${escapeHtml(e.BusinessName || "Unnamed establishment")}</h3><div class="address">${escapeHtml(m.address || "Address not supplied")}</div></div><span class="pill ${isManual ? "manual" : pillClass}">${isManual ? "Manually associated · user review" : escapeHtml(m.assessment || "Evidence found")}</span></div><div class="meta-grid"><span>Business type<br><b>${escapeHtml(e.BusinessType || "Not supplied")}</b></span><span>Hygiene result<br><b>${escapeHtml(ratingLabel(e))}</b></span><span>Rating date<br><b>${escapeHtml((e.RatingDate || "").slice(0, 10) || "Not supplied")}</b></span><span>FSA ID<br><b>${escapeHtml(e.FHRSID ?? "Not supplied")}</b></span></div><div class="evidence"><h4>Supporting evidence</h4>${isManual ? `<div class="notice notice-warning"><strong>Manual association.</strong> Automated matching did not establish a direct link. This premises was added by the user for confirmation; verify the operator relationship independently.</div>` : ""}${(m.evidence || []).map((item) => `<div class="evidence-item"><strong>${escapeHtml(item.label)}</strong><p>${escapeHtml(item.detail)}</p>${item.sourceText ? `<div class="source-text">${escapeHtml(item.sourceText)}</div>` : ""}</div>`).join("") || `<p class="section-copy">No company-level evidence available.</p>`}</div>${(relevant.length > 1 && !latestResult?.enrichedBusiness) || selectionEditing ? `<label class="premises-select"><input type="checkbox" class="premises-choice" data-fhrsid="${escapeHtml(e.FHRSID ?? "")}" ${selectedPremisesIds.has(String(e.FHRSID ?? "")) ? "checked" : ""}> Select this premises</label>` : ""}</article>`;
  }).join("") : (() => {
    const candidateCount = (data.matchingCandidates || data.premises || []).length;
    return `<div class="empty no-premises-empty"><strong>No automatically matched premises identified.</strong><br>${candidateCount ? `The FSA search found ${candidateCount} candidate records, but the automated checks could not establish a sufficiently supported association. You can review the full candidate list and manually identify a premises.` : "No FSA establishment candidates were returned for this search."}${candidateCount ? `<div class="empty-actions"><button type="button" class="confirm-premises-button" id="review-fsa-candidates">Review FSA candidates in Matching Logic →</button></div>` : ""}</div>`;
  })();
  const selectionActions = relevant.length ? `<section class="premises-confirmation"><div><h3>${selectionEditing ? "Amend premises selection" : "Confirm premises association"}</h3><p class="section-copy">${relevant.length === 1 ? "Review the evidence, then confirm this premises to generate the enriched business record." : "Select one or more premises. Manually associated candidates are clearly identified and retain their original evidence classification."}</p></div><div class="confirmation-actions">${latestResult?.enrichedBusiness ? `<button type="button" class="button-secondary" id="amend-selection-button">Amend selection</button>` : ""}<button type="button" class="confirm-premises-button" id="confirm-premises-button" ${selectedPremisesIds.size === 0 ? "disabled" : ""}>${latestResult?.enrichedBusiness ? "Regenerate enriched record" : "Confirm premises & generate record"}</button></div></section>` : "";
  const suggestions = (data.companyCandidates || []).length ? `<section class="subsection"><h3>Possible Companies House name matches</h3><p class="section-copy">These are name-search suggestions generated from FSA business names, not confirmed operators of the premises.</p>${data.companyCandidates.map((item) => `<article class="company-card"><strong>${escapeHtml(item.company.title || item.company.company_name || "Unnamed company")}</strong><div class="address">${escapeHtml(item.company.company_number || "")} · ${escapeHtml(item.company.company_status || "Status unknown")}</div><p class="section-copy">Companies House search term: ${escapeHtml(item.searchedName)}</p></article>`).join("")}</section>` : "";
  const charges = (data.chargeProperties || []).length ? `<section class="subsection"><h3>Company charge property references</h3><p class="section-copy">Historical charge particulars are leads for review, not proof of current occupation.</p><div class="property-list">${data.chargeProperties.map((property) => `<div class="property-item"><strong>${escapeHtml(property.address)}</strong><small>Charge ${escapeHtml(property.sources?.map((source) => source.chargeNumber).filter(Boolean).join(", ") || "reference unavailable")}</small></div>`).join("")}</div></section>` : "";
  root.innerHTML = `${warningBlock}${selectionNotice}
    <div class="source-comparison">
      <div>${companyHtml}${suggestions}${charges}</div>
      <section class="subsection"><div class="section-heading"><div><p class="eyebrow">FOOD STANDARDS AGENCY</p><h3>Premises &amp; hygiene results</h3></div><span class="result-total">${relevant.length} for review</span></div>${premisesHtml}${selectionActions}</section>
    </div>
    ${(data.discrepancies || []).length ? `<section class="subsection discrepancy-panel"><h3>Potential business activity discrepancies</h3>${data.discrepancies.map((item) => `<article class="notice notice-warning"><strong>${escapeHtml(item.title)}</strong><p>FSA candidate: ${escapeHtml(item.establishmentName || "Establishment")} · ${escapeHtml(item.establishmentAddress || "")}</p><p>Companies House SIC: ${escapeHtml((item.companiesHouse || []).join(", "))}<br>FSA classification: ${escapeHtml(item.fsa)}</p><p>${escapeHtml(item.detail)}</p></article>`).join("")}</section>` : ""}
    <div class="disclaimer">${escapeHtml(data.disclaimer || "Potential associations only. Hygiene information is not a complete insurance risk assessment.")}</div>`;
  root.querySelectorAll(".premises-choice").forEach((choice) => choice.addEventListener("change", () => {
    const id = choice.dataset.fhrsid;
    if (choice.checked) selectedPremisesIds.add(id);
    else selectedPremisesIds.delete(id);
    const confirm = $("#confirm-premises-button");
    if (confirm) confirm.disabled = selectedPremisesIds.size === 0;
  }));
  $("#amend-selection-button")?.addEventListener("click", () => {
    selectionEditing = true;
    renderBusinessView(latestResult);
  });
  $("#confirm-premises-button")?.addEventListener("click", () => generateEnrichedRecord());
  $("#review-fsa-candidates")?.addEventListener("click", () => {
    switchTab("matching");
    requestAnimationFrame(() => {
      const panel = $("#view-matching .manual-match-panel");
      panel?.scrollIntoView({ behavior: "smooth", block: "start" });
      $("#manual-candidate-search")?.focus({ preventScroll: true });
    });
  });
}


function generateEnrichedRecord() {
  if (!latestResult || !enrichedRecordTemplate) return;
  const template = enrichedRecordTemplate;
  const selected = getReviewPremises(latestResult).filter((candidate) => selectedPremisesIds.has(String(candidate.establishment?.FHRSID ?? "")));
  if (!selected.length) { setStatus("Select at least one relevant premises before generating the record.", true); return; }
  const record = structuredClone(template);
  record.generatedAt = new Date().toISOString();
  record.fsaEstablishments = selected.map((item) => ({
    establishment: item.establishment,
    assessment: item.match,
    selection: manualPremisesIds.has(String(item.establishment?.FHRSID ?? "")) ? "user_confirmed_manual_association" : "user_confirmed",
    associationMethod: manualPremisesIds.has(String(item.establishment?.FHRSID ?? "")) ? "manual_user_selection" : "automated_evidence_reviewed_by_user"
  }));
  record.dataQuality = {
    ...record.dataQuality,
    selectedPremisesCount: selected.length,
    manuallyAssociatedPremisesCount: selected.filter((item) => manualPremisesIds.has(String(item.establishment?.FHRSID ?? ""))).length,
    premisesRequireUserReview: false,
    manualAssociationsRequireIndependentVerification: selected.some((item) => manualPremisesIds.has(String(item.establishment?.FHRSID ?? "")))
  };
  latestResult.enrichedBusiness = record;
  selectionEditing = false;
  $("#enriched-json").textContent = JSON.stringify(record, null, 2);
  $("#enriched-json").classList.add("hidden");
  $("#view-json-button").textContent = "View JSON";
  renderEnrichedSummary(record);
  $("#enriched-section").classList.remove("hidden");
  renderBusinessView(latestResult);
  setStatus(`Enriched business record generated with ${selected.length} confirmed premises.`);
  requestAnimationFrame(() => $("#enriched-section").scrollIntoView({ behavior: "smooth", block: "start" }));
}

function renderApiInspector(data) {
  const root = $("#view-api");
  const requests = data.requestActivity || [];
  root.innerHTML = `<div class="inspector-intro"><div><p class="eyebrow">UPSTREAM ACTIVITY</p><h2>API request log</h2><p class="section-copy">Each expandable request includes its endpoint, parameters, timing, status and returned data. Authentication headers and API keys are never displayed.</p></div><span class="result-total">${requests.length} requests</span></div>${requests.length ? requests.map((request, index) => `<details class="request-card" ${index === 0 ? "open" : ""}><summary><span class="request-source"><b>${escapeHtml(request.source)}</b><small>${escapeHtml(request.operation)}</small></span><span class="request-meta"><span class="status-code ${request.ok ? "ok" : "bad"}">${escapeHtml(request.status ?? "ERR")}</span><span>${formatDuration(request.durationMs)}</span><span>${request.resultCount ?? "—"} results</span></span></summary><div class="request-body"><div class="request-fields"><span>Method<br><b>${escapeHtml(request.method)}</b></span><span>Endpoint<br><b>${escapeHtml(request.endpoint)}</b></span><span>Timestamp<br><b>${escapeHtml(request.timestamp)}</b></span></div><h4>Parameters</h4><pre>${pretty(request.parameters || {})}</pre>${request.error ? `<p class="error-text">${escapeHtml(request.error)}</p>` : ""}<h4>Response data</h4><pre>${pretty(request.responseBody ?? null)}</pre></div></details>`).join("") : `<div class="empty">No API requests were recorded.</div>`}`;
}

function renderMatchingView(data) {
  const root = $("#view-matching");
  const candidates = data.matchingCandidates || data.premises || [];
  const relevant = candidates.filter((candidate) => candidate.match?.relevant);
  const diagnostic = candidates.length - relevant.length;
  const steps = data.matchingSteps || [
    `Search direction: ${data.searchDirection || "company-first"}.`,
    `Company search returned ${(data.companySearchResults || []).length} Companies House candidates.`,
    `FSA search discovered ${candidates.length} establishment candidates.`,
    `${relevant.length} candidates retained as relevant; ${diagnostic} retained for diagnostics only.`
  ];
  root.innerHTML = `<div class="inspector-intro"><div><p class="eyebrow">TRANSPARENT DECISION TRAIL</p><h2>Matching logic</h2><p class="section-copy">Automated evidence is deliberately cautious. If you recognise a premises that the matching rules could not link, you can manually add it for human review without changing its evidence classification.</p></div><span class="result-total">${candidates.length} candidates</span></div><section class="subsection"><h3>Search and decision steps</h3><ol class="decision-steps">${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol></section><div class="metric-row"><div class="metric"><strong>${relevant.length}</strong><span>Automated relevant</span></div><div class="metric"><strong>${diagnostic}</strong><span>Diagnostic only</span></div><div class="metric"><strong>${data.registeredOfficePostcodeFallbackUsed ? "Yes" : "No"}</strong><span>Registered-office fallback</span></div></div><section class="manual-match-panel"><h3>Can't find a relevant match?</h3><p class="section-copy">Search all discovered FSA candidates by trading name, premises name, address or postcode. Select the correct establishment(s), then add them to Business View for explicit confirmation.</p><div class="manual-match-controls"><input id="manual-candidate-search" type="search" placeholder="Search business name, address or postcode…" aria-label="Search all FSA candidates"><select id="candidate-filter" aria-label="Filter candidate evidence"><option value="all" selected>All candidates (${candidates.length})</option><option value="relevant">Automated relevant (${relevant.length})</option><option value="diagnostic">Diagnostic only (${diagnostic})</option><option value="potential">Potential association</option><option value="limited">Limited evidence</option><option value="none">No direct link</option></select></div><div class="manual-match-actions"><span id="manual-selection-count">0 candidates selected</span><button type="button" id="add-manual-candidates" ${candidates.length ? "" : "disabled"}>Add selected to premises review</button></div><div id="candidate-list" class="candidate-list">${candidateCards(candidates)}</div></section>`;
  const updateList = () => {
    const filter = $("#candidate-filter").value;
    const query = $("#manual-candidate-search").value.trim().toLowerCase();
    const filtered = candidates.filter((candidate) => {
      const match = candidate.match || {};
      const e = candidate.establishment || {};
      const passesFilter = filter === "relevant" ? match.relevant : filter === "diagnostic" ? !match.relevant : filter === "potential" ? match.assessmentKey === "potential_association" : filter === "limited" ? match.assessmentKey === "limited_evidence" : filter === "none" ? match.assessmentKey === "no_direct_link" : true;
      const haystack = [e.BusinessName,e.AddressLine1,e.AddressLine2,e.AddressLine3,e.AddressLine4,e.PostCode,e.FHRSID].join(" ").toLowerCase();
      return passesFilter && (!query || haystack.includes(query));
    });
    $("#candidate-list").innerHTML = candidateCards(filtered);
    $("#candidate-list").querySelectorAll(".manual-candidate-choice").forEach((choice) => choice.addEventListener("change", () => {
      const id = String(choice.dataset.fhrsid);
      if (choice.checked) manualCandidateSelectionIds.add(id); else manualCandidateSelectionIds.delete(id);
      updateManualSelectionCount();
    }));
  };
  $("#candidate-filter").addEventListener("change", updateList);
  $("#manual-candidate-search").addEventListener("input", updateList);
  $("#add-manual-candidates").addEventListener("click", () => {
    const selected = candidates.filter((candidate) => manualCandidateSelectionIds.has(String(candidate.establishment?.FHRSID ?? "")));
    if (!selected.length) return;
    selected.forEach((candidate) => {
      const id = String(candidate.establishment?.FHRSID ?? "");
      if (!id) return;
      manualPremisesIds.add(id);
      selectedPremisesIds.add(id);
    });
    manualCandidateSelectionIds.clear();
    const hadGeneratedRecord = Boolean(latestResult.enrichedBusiness);
    if (hadGeneratedRecord) clearGeneratedRecord();
    selectionEditing = hadGeneratedRecord;
    renderBusinessView(latestResult);
    switchTab("business");
    setStatus(`${selected.length} candidate${selected.length === 1 ? "" : "s"} added as manual associations. Review the warning and confirm to generate the record.`);
  });
  updateList();
}
function updateManualSelectionCount() {
  const count = manualCandidateSelectionIds.size;
  const label = $("#manual-selection-count");
  const button = $("#add-manual-candidates");
  if (label) label.textContent = `${count} candidate${count === 1 ? "" : "s"} selected`;
  if (button) button.disabled = count === 0;
}
function getReviewPremises(data) {
  const all = data.matchingCandidates || data.premises || [];
  const byId = new Map();
  [...(data.premises || []), ...all.filter((candidate) => manualPremisesIds.has(String(candidate.establishment?.FHRSID ?? "")))].forEach((candidate) => {
    const id = String(candidate.establishment?.FHRSID ?? "");
    if (id) byId.set(id, candidate);
  });
  return [...byId.values()];
}
function candidateCards(candidates) {
  if (!candidates.length) return `<div class="empty">No candidates match this filter.</div>`;
  return candidates.map((candidate) => {
    const e = candidate.establishment || {};
    const m = candidate.match || {};
    const id = String(e.FHRSID ?? "");
    const evidence = (m.evidence || []).map((item) => `<div class="evidence-item"><strong>${escapeHtml(item.label)}</strong><p>${escapeHtml(item.detail)}</p>${item.sourceText ? `<div class="source-text">${escapeHtml(item.sourceText)}</div>` : ""}</div>`).join("") || `<p class="section-copy">No company-to-establishment evidence identified.</p>`;
    return `<details class="candidate-card"><summary><span class="candidate-name"><b>${escapeHtml(e.BusinessName || "Unnamed establishment")}</b><small>${escapeHtml(m.address || [e.AddressLine1,e.AddressLine2,e.PostCode].filter(Boolean).join(", "))} · FSA ID ${escapeHtml(id || "unknown")}</small></span><span class="candidate-tags"><span class="pill ${m.relevant ? "strong" : "muted"}">${m.relevant ? "Relevant" : "Diagnostic only"}</span><span class="pill">${escapeHtml(m.assessment || "Not assessed")}</span></span></summary><div class="candidate-body"><label class="manual-candidate-select"><input type="checkbox" class="manual-candidate-choice" data-fhrsid="${escapeHtml(id)}" ${manualCandidateSelectionIds.has(id) ? "checked" : ""} ${!id ? "disabled" : ""}> Manually associate this premises for user confirmation</label><h4>Evidence and reasoning</h4>${evidence}<h4>Discovery source</h4><p class="section-copy">${escapeHtml((candidate.discoverySources || []).join(", ") || "FSA-first search")}</p><details class="raw-record"><summary>View raw FSA record</summary><pre>${pretty(e)}</pre></details></div></details>`;
  }).join("");
}

function renderEnrichedSummary(record) {
  const root = $("#enriched-summary");
  if (!record || !Object.keys(record).length) { root.innerHTML = ""; return; }
  const company = record.company || {};
  const premises = record.fsaEstablishments || [];
  const discrepancies = record.discrepancies || [];
  root.innerHTML = `<div class="summary-grid">
    <article class="company-card"><p class="eyebrow">LEGAL ENTITY</p><h3>${escapeHtml(company.legalName || "Company not selected")}</h3><p>${escapeHtml(company.companyNumber || "")} · ${escapeHtml(company.companyStatus || "Status unknown")}</p><p class="address">${escapeHtml(companyAddress(company.registeredOffice || {}) || "Registered office not supplied")}</p><p>${(company.sicCodes || []).map((sic) => `<span class="summary-tag">${escapeHtml(sic.code)} · ${escapeHtml(sic.description)}</span>`).join(" ")}</p></article>
    <article class="company-card"><p class="eyebrow">SELECTED PREMISES</p><h3>${premises.length} selected</h3>${premises.length ? premises.map((item) => `<p><strong>${escapeHtml(item.establishment?.BusinessName || "Unnamed premises")}</strong><br><span class="address">${escapeHtml([item.establishment?.AddressLine1,item.establishment?.AddressLine2,item.establishment?.PostCode].filter(Boolean).join(", "))}</span><br>${escapeHtml(ratingLabel(item.establishment || {}))}${item.selection === "user_confirmed_manual_association" ? `<br><span class="pill manual">Manual association · user confirmed</span>` : ""}</p>`).join("") : `<p class="section-copy">No premises selected. Select a sufficiently supported candidate in the Business View.</p>`}</article>
    <article class="company-card"><p class="eyebrow">REVIEW ITEMS</p><h3>${discrepancies.length} potential discrepancy${discrepancies.length === 1 ? "" : "ies"}</h3>${discrepancies.length ? discrepancies.map((item) => `<p><strong>${escapeHtml(item.title)}</strong><br>${escapeHtml(item.fsa)}</p>`).join("") : `<p class="section-copy">No potential business activity differences identified by the available comparison.</p>`}</article>
  </div>`;
}
