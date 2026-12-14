const SIC_DESCRIPTIONS = {
  "56101": "Licensed restaurants",
  "56102": "Unlicensed restaurants and cafes",
  "56103": "Take-away food shops and mobile food stands",
  "56210": "Event catering activities",
  "56290": "Other food services",
  "56301": "Licensed clubs",
  "56302": "Public houses and bars",
  "46320": "Wholesale of meat and meat products",
  "46330": "Wholesale of dairy products, eggs and edible oils and fats",
  "46341": "Wholesale of fruit and vegetable juices, mineral water and soft drinks",
  "46342": "Wholesale of wine, beer, spirits and other alcoholic beverages",
  "46390": "Non-specialised wholesale of food, beverages and tobacco"
};

export function describeSicCodes(codes = []) {
  return (codes || []).map((code) => ({
    code: String(code),
    description: SIC_DESCRIPTIONS[String(code)] || "Description not available in the built-in SIC lookup"
  }));
}

function activityGroupFromSic(code) {
  const value = String(code);
  if (["56101", "56102"].includes(value)) return "restaurant";
  if (value === "56103") return "takeaway";
  if (["56210", "56290"].includes(value)) return "catering";
  if (["56301", "56302"].includes(value)) return "pub_bar";
  if (value.startsWith("46")) return "food_wholesale";
  return "other";
}

function activityGroupFromFsa(value = "") {
  const text = String(value).toLowerCase();
  if (/take.?away|sandwich|fast food|fish and chip/.test(text)) return "takeaway";
  if (/restaurant|cafe|canteen|bistro/.test(text)) return "restaurant";
  if (/pub|bar|nightclub|licensed club/.test(text)) return "pub_bar";
  if (/cater|food service/.test(text)) return "catering";
  if (/wholesale|distributor|food manufacturer|manufacturer/.test(text)) return "food_wholesale";
  return "unknown";
}

export function compareBusinessActivity(sicCodes = [], fsaBusinessType = "") {
  const fsaGroup = activityGroupFromFsa(fsaBusinessType);
  const sicGroups = [...new Set((sicCodes || []).map(activityGroupFromSic).filter((group) => group !== "other"))];
  if (!fsaBusinessType || fsaGroup === "unknown" || !sicGroups.length) return null;
  if (sicGroups.includes(fsaGroup)) return null;
  return {
    type: "business_activity_difference",
    severity: "review",
    title: "Potential difference in business activity",
    companiesHouse: (sicCodes || []).map(String),
    fsa: String(fsaBusinessType),
    detail: "The Companies House SIC classification and FSA business type fall into different broad activity groups. This may reflect different or additional activities; it is a prompt for broker review, not proof of an error."
  };
}
