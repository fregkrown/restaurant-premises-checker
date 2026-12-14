import { trackedFetch } from "./request.js";

const BASE = "https://api.company-information.service.gov.uk";

function basicAuth(key) {
  return `Basic ${btoa(`${key}:`)}`;
}

export async function companiesHouse(path, apiKey, requestLog, operation = "Companies House request") {
  if (!apiKey) {
    const error = new Error("Companies House API key is not configured.");
    error.status = 503;
    error.source = "Companies House";
    throw error;
  }

  const url = `${BASE}${path}`;
  const body = await trackedFetch({
    url,
    source: "Companies House",
    operation,
    headers: {
      Authorization: basicAuth(apiKey),
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(12000),
    requestLog
  });

  if (!body) {
    const error = new Error("Companies House returned an unreadable response.");
    error.status = 502;
    error.source = "Companies House";
    throw error;
  }
  return body;
}

export function searchCompanies(query, apiKey, requestLog) {
  return companiesHouse(
    `/search/companies?q=${encodeURIComponent(query)}&items_per_page=10`,
    apiKey,
    requestLog,
    "Company search"
  );
}

export function getCompany(companyNumber, apiKey, requestLog) {
  return companiesHouse(
    `/company/${encodeURIComponent(companyNumber)}`,
    apiKey,
    requestLog,
    "Company profile"
  );
}

export function getCharges(companyNumber, apiKey, requestLog) {
  return companiesHouse(
    `/company/${encodeURIComponent(companyNumber)}/charges?items_per_page=100`,
    apiKey,
    requestLog,
    "Company charges"
  );
}
