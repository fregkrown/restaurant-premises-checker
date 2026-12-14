import {
  searchCompanies,
  getCompany,
  getCharges
} from "./integrations/companies-house.js";
import { searchFsa } from "./integrations/fsa.js";
import { createRequestLog } from "./integrations/request.js";
import { extractChargeProperties } from "./matching/charge-properties.js";
import { buildPremisesResults, applyAutomaticPremisesSelection } from "./matching/evidence.js";
import { describeSicCodes, compareBusinessActivity } from "./matching/activity.js";

const DISCLAIMER = "Potential associations only. A registered-office match or historical charge reference does not prove that the company currently owns or operates an establishment. Food hygiene information is not a complete insurance risk assessment.";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  }
});

function publicError(error, source) {
  const status = error.status === 429 ? 429
    : error.status === 503 ? 503
      : error.status === 400 ? 400 : 502;
  const message = error.status === 429
    ? `${source} rate limit reached. Please wait before trying again.`
    : error.status === 503
      ? `${source} API configuration is unavailable. Check that the API key is configured.`
      : error.status === 401 || error.status === 403
        ? `${source} rejected the API credentials (HTTP ${error.status}). Check the API key and its access.`
        : error.status === 404
          ? `${source} could not find the requested company record (HTTP 404). Check the registration number.`
          : error.status === 400
            ? `${source} rejected the search request: ${error.message}`
            : error.status >= 500
              ? `${source} is temporarily unavailable (HTTP ${error.status}) after an automatic retry. Please try again shortly.`
              : `${source} request failed or timed out after an automatic retry. Check the request details below and try again.`;
  return json({
    error: message,
    source,
    upstreamStatus: error.status ?? null
  }, status);
}

function validCompanyNumber(value) {
  return /^(?:\d{8}|[A-Z]{2}\d{6})$/i.test(value);
}

function validPostcode(value) {
  return !value || /^[A-Z0-9 ]{5,8}$/i.test(value);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);

    if (url.pathname === "/api/search") {
      const query = (url.searchParams.get("q") ?? "").trim();
      if (query.length < 2 || query.length > 100) {
        return json({ error: "Enter at least 2 characters (maximum 100)." }, 400);
      }
      const requestLog = createRequestLog();
      try {
        let items;
        if (validCompanyNumber(query)) {
          const company = await getCompany(query.toUpperCase(), env.COMPANIES_HOUSE_API_KEY, requestLog);
          items = [{
            title: company.company_name,
            company_number: company.company_number,
            company_status: company.company_status,
            address: company.registered_office_address
          }];
        } else {
          const result = await searchCompanies(query, env.COMPANIES_HOUSE_API_KEY, requestLog);
          items = result.items ?? [];
        }
        return json({
          items,
          requestActivity: requestLog.requests
        });
      } catch (error) {
        return json({
          ...JSON.parse(await publicError(error, "Companies House").text()),
          requestActivity: requestLog.requests
        }, error.status === 429 ? 429 : error.status === 503 ? 503 : 502);
      }
    }

    if (url.pathname === "/api/check") {
      const companyNumber = (url.searchParams.get("companyNumber") ?? "").trim().toUpperCase();
      const postcode = (url.searchParams.get("postcode") ?? "").trim().toUpperCase();
      const tradingName = (url.searchParams.get("tradingName") ?? "").trim();
      if (!validCompanyNumber(companyNumber)) {
        return json({ error: "A valid Companies House number is required." }, 400);
      }
      if (!validPostcode(postcode)) {
        return json({ error: "Enter a valid UK postcode, or leave it blank." }, 400);
      }
      if (tradingName.length > 100) {
        return json({ error: "Trading name must be 100 characters or fewer." }, 400);
      }

      const requestLog = createRequestLog();
      let company;
      let charges = { total_count: 0, items: [] };
      const warnings = [];

      try {
        company = await getCompany(companyNumber, env.COMPANIES_HOUSE_API_KEY, requestLog);
      } catch (error) {
        return json({
          ...JSON.parse(await publicError(error, "Companies House").text()),
          requestActivity: requestLog.requests
        }, error.status === 429 ? 429 : error.status === 503 ? 503 : 502);
      }

      try {
        charges = await getCharges(companyNumber, env.COMPANIES_HOUSE_API_KEY, requestLog);
      } catch (error) {
        warnings.push(`Companies House charges could not be retrieved: ${error.message}`);
      }

      const propertyExtraction = extractChargeProperties(charges);
      const fsa = await searchFsa({
        name: company.company_name,
        tradingName,
        postcode,
        registeredOfficePostcode: company.registered_office_address?.postal_code ?? "",
        registeredOfficeAddress: company.registered_office_address ?? {},
        propertyAddresses: propertyExtraction.properties,
        requestLog
      });

      if (fsa.searchErrors.length) {
        warnings.push(...fsa.searchErrors.map((item) =>
          `FSA ${item.type} search failed${item.status ? ` (HTTP ${item.status})` : ""}: ${item.message}`
        ));
      }

      const matchingCandidates = buildPremisesResults(
        company,
        charges,
        fsa.establishments,
        { tradingName }
      );
      for (const candidate of matchingCandidates) {
        const id = String(candidate.establishment.FHRSID ?? "");
        candidate.discoverySources = fsa.discoveredBy[id] ?? [];
      }
      const premises = matchingCandidates.filter((item) => item.match.relevant);
      const excludedCandidates = matchingCandidates.filter((item) => !item.match.relevant);
      const selection = applyAutomaticPremisesSelection(premises);
      const selectedPremises = selection.selected;
      const sicCodeDetails = describeSicCodes(company.sic_codes ?? []);
      const discrepancies = premises.flatMap((candidate) => {
        const discrepancy = compareBusinessActivity(
          company.sic_codes ?? [],
          candidate.establishment.BusinessType ?? candidate.establishment.BusinessTypeName ?? ""
        );
        return discrepancy ? [{
          ...discrepancy,
          establishmentId: candidate.establishment.FHRSID ?? null,
          establishmentName: candidate.establishment.BusinessName ?? null,
          establishmentAddress: [
            candidate.establishment.AddressLine1, candidate.establishment.AddressLine2,
            candidate.establishment.AddressLine3, candidate.establishment.PostCode
          ].filter(Boolean).join(", ")
        }] : [];
      });
      const enrichedBusiness = {
        schemaVersion: "1.0",
        generatedAt: new Date().toISOString(),
        company: {
          companyNumber: company.company_number,
          legalName: company.company_name,
          companyStatus: company.company_status,
          companyType: company.type,
          incorporationDate: company.date_of_creation ?? null,
          registeredOffice: company.registered_office_address ?? null,
          sicCodes: sicCodeDetails
        },
        userProvided: {
          tradingName: tradingName || null,
          postcode: postcode || null
        },
        charges: {
          totalCount: charges.total_count ?? 0,
          items: charges.items ?? []
        },
        chargeProperties: propertyExtraction.properties,
        fsaEstablishments: selectedPremises.map((item) => ({
          establishment: item.establishment,
          assessment: item.match,
          selection: "automatically_selected"
        })),
        discrepancies,
        dataQuality: {
          warnings,
          chargesForReview: propertyExtraction.chargesForReview,
          fsaSearchesTruncated: fsa.truncated,
          fsaCandidateCount: matchingCandidates.length,
          relevantEstablishmentCount: premises.length,
          selectedPremisesCount: selectedPremises.length,
          premisesRequireUserReview: selection.requiresReview,
          diagnosticOnlyEstablishmentCount: excludedCandidates.length,
          registeredOfficePostcodeFallbackUsed: fsa.registeredOfficePostcodeFallbackUsed,
          propertySearchesRun: fsa.propertySearchesRun,
          propertySearchesOmitted: fsa.propertySearchesOmitted
        },
        disclaimer: DISCLAIMER
      };

      return json({
        enrichedBusiness,
        company,
        charges: {
          total_count: charges.total_count ?? 0,
          items: charges.items ?? []
        },
        chargeProperties: propertyExtraction.properties,
        chargesForReview: propertyExtraction.chargesForReview,
        premises,
        selectedPremises,
        sicCodeDetails,
        discrepancies,
        matchingCandidates,
        excludedCandidates,
        fsaSearch: fsa.searches,
        fsaSearchErrors: fsa.searchErrors,
        fsaResultsTruncated: fsa.truncated,
        propertySearchesRun: fsa.propertySearchesRun,
        propertySearchesOmitted: fsa.propertySearchesOmitted,
        registeredOfficePostcodeFallbackUsed: fsa.registeredOfficePostcodeFallbackUsed,
        matchingSteps: [
          `Started with Companies House search for: ${company.company_name} (${company.company_number}).`,
          `Retrieved the company profile and ${charges.items?.length ?? 0} charge records.`,
          `Searched FSA using the simplified legal name${tradingName ? `, trading name "${tradingName}"` : ""}${postcode ? ` and supplied postcode "${postcode}"` : ""}.`,
          `Applied charge-address and registered-office comparisons to ${matchingCandidates.length} discovered FSA candidates.`,
          `${premises.length} candidates retained for review; ${excludedCandidates.length} excluded as diagnostic-only records.`,
          selectedPremises.length
            ? "One sufficiently supported premises candidate was automatically selected."
            : "No single premises candidate met the automatic-selection rule; user review is required."
        ],
        warnings,
        requestActivity: requestLog.requests,
        disclaimer: DISCLAIMER
      });
    }

    return json({ error: "API route not found." }, 404);
  }
};
