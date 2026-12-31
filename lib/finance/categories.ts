// Spending taxonomy defaults + keyword categorizer. This module has no
// server-only dependencies so it can run in the browser during statement import.
//
// Groups and categories live in the database (spending_groups /
// spending_categories) so their labels can be renamed under Manage. The
// built-in ones also carry a fixed slug, which is what the keyword and issuer
// rules below point at — renaming "Dining" to "Eating out" never breaks them.

export const DEFAULT_GROUPS = [
  { slug: "fixed", name: "Fixed" },
  { slug: "essentials", name: "Essentials" },
  { slug: "travel", name: "Travel" },
  { slug: "lifestyle", name: "Lifestyle" },
  { slug: "other", name: "Fees & other" },
] as const;

export const DEFAULT_CATEGORIES = [
  { slug: "housing", name: "Housing", group: "fixed" },
  { slug: "utilities", name: "Utilities & phone", group: "fixed" },
  { slug: "insurance", name: "Insurance", group: "fixed" },
  { slug: "subscriptions", name: "Subscriptions", group: "fixed" },
  { slug: "groceries", name: "Groceries", group: "essentials" },
  { slug: "getting_around", name: "Getting around", group: "essentials" },
  { slug: "health", name: "Health", group: "essentials" },
  { slug: "personal_care", name: "Personal care", group: "essentials" },
  { slug: "household", name: "Home & household", group: "essentials" },
  { slug: "flights", name: "Flights", group: "travel" },
  { slug: "trains_buses", name: "Trains & buses", group: "travel" },
  { slug: "lodging", name: "Lodging", group: "travel" },
  { slug: "car_rental", name: "Car rental", group: "travel" },
  { slug: "trip_gas", name: "Gas", group: "travel" },
  { slug: "trip_food", name: "Food", group: "travel" },
  { slug: "activities", name: "Tours & activities", group: "travel" },
  { slug: "trip_extras", name: "Trip extras", group: "travel" },
  { slug: "dining", name: "Dining", group: "lifestyle" },
  { slug: "shopping", name: "Shopping", group: "lifestyle" },
  { slug: "fun", name: "Entertainment", group: "lifestyle" },
  { slug: "gifts", name: "Gifts & donations", group: "lifestyle" },
  { slug: "education", name: "Education", group: "lifestyle" },
  { slug: "fees", name: "Card & bank fees", group: "other" },
  { slug: "taxes", name: "Taxes & government", group: "other" },
] as const;

export type CategorySlug = (typeof DEFAULT_CATEGORIES)[number]["slug"];

/**
 * Categories that depend on the occasion, not the merchant: a Chipotle on a
 * trip is trip food, the one near home is Dining. Picking one by hand never
 * teaches a merchant rule, or every later Chipotle would follow it. Gas is the
 * same: a road trip's is Gas, the station near home is Getting around.
 */
export const OCCASION_SLUGS: ReadonlySet<string> = new Set(["trip_food", "trip_gas"]);

/** Label for transactions no rule could place. Not a stored category. */
export const UNCATEGORIZED = "Uncategorized";

// Airport food is trip food. Codes are matched only once a description has
// already read as food, and the ones that are also words (SAN, SEA, DEN, …)
// are left out.
const AIRPORT =
  /airport|\bterminal\b|hmshost|hms host|hudson news|paradies|\b(ord|mdw|bwi|dca|iad|sfo|sjc|lax|jfk|lga|ewr|bos|atl|dfw|iah|phx|msp|dtw|clt|mco|slc|pdx|bna|hnl|ogg|lih|sna|smf|rdu|msy|tpa|fll)\b/i;

// First match wins, so order matters: travel comes before everyday transport
// (an airline isn't "getting around"), card fees and insurance after trip
// extras (a bag fee and travel insurance are trip costs), subscriptions before
// shopping (Amazon Prime vs Amazon), dining before getting around (Uber Eats
// vs Uber), and the broad words (store, shop, market) come last.
const RULES: [RegExp, CategorySlug][] = [
  [/hertz|\bavis\b|enterprise rent|budget rent|national car|alamo|\bsixt\b|\bturo\b|thrifty|dollar rent|car rental|rental car|rent a car|zipcar|getaround/i, "car_rental"],
  [/airline|airways|air lines|delta air|united air|american air|southwest|\bsouthwes\b|jetblue|alaska air|spirit air|frontier air|hawaiian air|air canada|lufthansa|british air|emirates|qatar air|\bklm\b|air france|japan airlines|cathay|singapore air|eva air|korean air|ryanair|easyjet|aeromexico|volaris|airfare/i, "flights"],
  [/amtrak|greyhound|flix ?bus|megabus/i, "trains_buses"],
  [/hotel|marriott|hilton|hyatt(?!sville)|airbnb|vrbo|\bihg\b|holiday inn|sheraton|westin|four seasons|motel|resort|hostel|booking\.com|expedia|agoda|hotels\.com|trip\.com|priceline|hostelworld/i, "lodging"],
  [/baggage|bag fee|travel insurance|tsa ?pre|global entry|known traveler|clear ?me|priority pass|duty free|inflight|in-flight|gogo air|luggage|bounce\.com|\bbounce\b/i, "trip_extras"],
  [/hmshost|hms host|hudson news|paradies/i, "trip_food"],
  [/\btours?\b|snorkel|\bsurf|scuba|\bdive shop|kayak|excursion|safari|whale watch|national park|state park|universal (orlando|studios)|disneyland|disney world|walt disney world|six flags|cedar point|wb studio|warner bros|getyourguide|viator|klook|sightseeing|city ?pass|recreation\.gov/i, "activities"],
  [/annual (membership )?fee|renewal (membership )?fee|card ?member fee|foreign (transaction|trans\.?|txn) fee|late (payment )?fee|interest charge|finance charge|overdraft|\batm\b.*fee|cash advance|returned payment|wire (transfer )?fee|monthly service fee|maintenance fee/i, "fees"],
  [/insurance|geico|state farm|progressive ins|allstate|lemonade ins|liberty mutual|farmers ins|nationwide ins/i, "insurance"],
  [/\birs\b|us treas|treasury|tax payment|tax pymt|franchise tax|dept of revenue|department of revenue|comptroller|\bdmv\b|motor vehicle|passport (agency|acceptance|services)|travel\.state\.gov|uscis|citation|county clerk|vital records/i, "taxes"],
  [/\brent\b|mortgage|apartment|property management|\bhoa\b|leasing office|landlord/i, "housing"],
  [/electric|water district|comcast|xfinity|spectrum|verizon|at&t|t-mobile|mint mobile|google fi|utility|utilities|pg&e|edison|con ?ed\b|internet service|sewer|waste management|\bpower\b|pepco|washington gas|dc water/i, "utilities"],
  [/netflix|spotify|\bhulu\b|disney ?\+|disney plus|hbo|max\.com|youtube premium|patreon|prime video|amazon prime|icloud|apple\.com\/bill|apple music|dropbox|\bnyt\b|new york times|substack|audible|adobe|github|notion|openai|chatgpt|anthropic|claude\.ai|peloton|\bgym\b|fitness|equinox|classpass|alltrails|blink device|blink fitness|uber one|dashpass/i, "subscriptions"],
  [/whole foods|trader joe|safeway|kroger|costco|aldi|grocer|supermarket|wegmans|publix|h-?e-?b|sprouts|instacart|99 ranch|h ?mart|ralphs|vons|albertsons|food lion|stop & shop|meijer|grocery outlet|lucky supermarket|smart & final|king soopers|niemann|fred meyer|harris teeter|giant eagle|hy-?vee|winco|food 4 less|save mart|nob hill|raley|giant food|\bgiant\b|\blidl\b|\bmarket\b|\bmart\b/i, "groceries"],
  [/pharmacy|\bcvs\b|walgreens|rite aid|medical|clinic|doctor|dental|dentist|hospital|optometr|kaiser|one medical|labcorp|quest diag|urgent care|physical therap|chiropract|lemonaid|\bhealth\b|therapy|counseling|vision|eyewear|warby parker/i, "health"],
  [/barber|haircut|hair salon|\bsalon\b|great clips|supercuts|sport clips|\bspa\b|massage|\bnails?\b|sephora|\bulta\b|bath & body|\blush\b|wax(ing)? center|european wax|drybar|cosmetic|beauty/i, "personal_care"],
  [/restaurant|caf[eé]|coffee|starbucks|mcdonald|chipotle|doordash|uber\W*eats|grubhub|dining|pizza|sushi|grill|taco|deli|bakery|dunkin|panera|jamba|smoothie|juice|burger king|\bkfc\b|wendy|popeyes|chick-?fil|shake shack|five guys|in-?n-?out|cava|sweetgreen|panda express|noodle|ramen|\bpho\b|eatery|kitchen|brewery|\bbar\b|bistro|\bwok\b|wings?\b|wngs|pinkberry|jack in the b|froyo|yogurt|boba|ice cream|creamery|cantina|\bbbq\b|\bfoods? llc|poke|chicken|bibibop|dolcezza|tresidder/i, "dining"],
  [/\buber\b|\blyft\b|shell|chevron|exxon|mobil|\barco\b|valero|\bgas\b|fuel|parking|transit|\bmetro\b|\bbart\b|clipper|\btoll|fastrak|e-?z ?pass|caltrain|\bdidi\b|\bgrab\b|\bmtr\b|\bmrt\b|subway station|car wash|jiffy lube|auto repair|circle k|quiktrip|\bqt \d|wawa|sheetz|speedway|racetrac|sunoco|citgo|ventra|\blime\b|\bbird\b|royal farms|smartrip|wmata|charmpass/i, "getting_around"],
  [/gofundme|donat|charit|red cross|unicef|wikimedia|actblue|winred|1-?800-?flowers|\bftd\b|florist|flowers|edible arrangement|gift card|giftcard|tithe|salvation army/i, "gifts"],
  [/home depot|lowe'?s|ikea|wayfair|bed bath|container store|ace hardware|hardware|laundr|dry clean|cleaners|u-?haul|\bpods\b|just junk|junk removal|two men and a truck|moving|storage unit|public storage|extra space|cubesmart|furniture|mattress/i, "household"],
  [/movie|cinema|\bamc\b|regal|theater|theatre|concert|ticketmaster|stubhub|seatgeek|eventbrite|\bsteam\b|playstation|xbox|nintendo|bowling|museum|\bzoo\b|golf|arcade|pinball|karaoke|aquarium|hot springs|\bski\b|lift ticket|climbing/i, "fun"],
  [/tuition|coursera|udemy|\bedx\b|skillshare|masterclass|duolingo|khan academy|brilliant\.org|textbook|chegg|pearson|mcgraw|bookstore|barnes|\bbooks?\b|kindle|exam fee|registrar|\bcourse\b/i, "education"],
  [/amazon|target|walmart|best buy|ebay|etsy|nike|apple store|nordstrom|macy|uniqlo|zara|h&m|\bstore\b|\bshop\b|wal-?mart|temu|shein|aliexpress|osprey|\brei\b|patagonia|gallery|tj ?maxx|marshalls|ross stores|old navy|\bgap\b/i, "shopping"],
];

// Issuer boilerplate that carries no merchant signal. Amex tags every online
// transaction "INTERNET CHARGE", which otherwise reads as an ISP bill and
// drags App Store charges into Utilities.
const DESCRIPTION_NOISE =
  /\binternet charge\b|\baplpay\b|\bapple pay\b|\bsq \*|\btst\* |\bpos debit\b|\brecurring payment\b/gi;

/** Best-guess category slug from a transaction description, or null. */
export function categorizeSlug(description: string): CategorySlug | null {
  const cleaned = description.replace(DESCRIPTION_NOISE, " ");
  for (const [re, slug] of RULES) {
    if (!re.test(cleaned)) continue;
    return slug === "dining" && AIRPORT.test(cleaned) ? "trip_food" : slug;
  }
  return null;
}

/**
 * Map an issuer-provided category string onto a slug, when it's specific
 * enough. A bare "Travel" isn't (flight? hotel?), so the description decides.
 */
export function issuerSlug(raw: string | null | undefined): CategorySlug | null {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (/\bfees?\b|interest charge|adjustment/.test(s)) return "fees";
  if (/airline|air travel/.test(s)) return "flights";
  if (/lodging|hotel/.test(s)) return "lodging";
  if (/car rental|rental car/.test(s)) return "car_rental";
  if (/grocery|groceries|supermarket/.test(s)) return "groceries";
  if (/dining|restaurant|food|\bbar\b/.test(s)) return "dining";
  if (/gas|fuel|automotive|transportation|transit|parking/.test(s)) return "getting_around";
  if (/personal care|beauty/.test(s)) return "personal_care";
  if (/health|medical|pharmacy|drug/.test(s)) return "health";
  if (/gift|donation|charit/.test(s)) return "gifts";
  if (/education|tuition/.test(s)) return "education";
  if (/government|\btax/.test(s)) return "taxes";
  if (/insurance/.test(s)) return "insurance";
  if (/utilit|phone|cable|internet/.test(s)) return "utilities";
  if (/subscription|streaming/.test(s)) return "subscriptions";
  if (/entertainment|recreation/.test(s)) return "fun";
  if (/home|hardware|household/.test(s)) return "household";
  if (/merchandise|shopping|retail/.test(s)) return "shopping";
  return null;
}

/**
 * Where a label from the old six-category scheme lands when nothing better
 * applies (used once, when moving existing data over). Bills and Other mixed
 * too many things to guess, so they stay unsorted for you to place.
 */
export function legacySlug(old: string | null | undefined): CategorySlug | null {
  switch (old) {
    case "Groceries":
      return "groceries";
    case "Dining":
      return "dining";
    case "Shopping":
      return "shopping";
    case "Transport":
      return "getting_around";
    default:
      return null;
  }
}

/**
 * Description reduced to something comparable across statements: lowercased,
 * issuer boilerplate removed, `*` treated as a separator, whitespace collapsed.
 * Store numbers and order refs survive here and are dropped by merchantKey.
 */
export function normalizeDescription(description: string): string {
  return description
    .replace(DESCRIPTION_NOISE, " ")
    .toLowerCase()
    .replace(/\*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Default match key for a learned rule — the leading words with anything
 * carrying a digit dropped, so "SAFEWAY 0923" and "SAFEWAY 1184" share a key.
 * Kept to two words; a rule can be widened or narrowed by editing it.
 */
export function merchantKey(description: string): string {
  return merchantWords(description).split(" ").slice(0, 2).join(" ");
}

/** The description reduced the way merchantKey reduces it, every word kept. */
function merchantWords(description: string): string {
  return (
    normalizeDescription(description)
      .split(" ")
      // Strip digit runs rather than dropping the whole word, or a descriptor
      // like HOTELCOM720789320459HOTELS.COM loses its merchant entirely and the
      // key collapses onto the trailing state code.
      .map((w) => w.replace(/\d+/g, "").replace(/^[^a-z]+|[^a-z.&/]+$/g, ""))
      // Three characters filters out state codes and leftovers like "t-".
      .filter((w) => w.length >= 3)
      .join(" ")
  );
}

/**
 * A rule matches when the description starts with its key, compared either
 * as written (for keys typed by hand) or reduced the way a learned key was
 * made. Without the reduced form a learned key like "lime rides" (from
 * "LIME*2 RIDES") never matched the next "LIME*5 RIDES", so a category picked
 * by hand didn't stick on the next import.
 */
export function matchMerchantRule<T extends { match_key: string }>(
  description: string,
  rules: T[]
): T | null {
  const normalized = normalizeDescription(description);
  const reduced = merchantWords(description);
  // Longest key first, so a narrow rule beats a broad one.
  const sorted = [...rules].sort((a, b) => b.match_key.length - a.match_key.length);
  return (
    sorted.find((r) => r.match_key && (normalized.startsWith(r.match_key) || reduced.startsWith(r.match_key))) ?? null
  );
}

/**
 * Category guess without a taught rule: the keyword rules first, then the
 * issuer's label. The keywords name merchants; the issuer's label is its
 * merchant-code bucket, which is often off for this kind of spending (Chase
 * files Lime scooters under Entertainment and TSA PreCheck under Bills &
 * Utilities; Capital One files Safeway and Costco under Merchandise).
 */
export function autoCategorySlug(description: string, issuerCategory: string | null | undefined): CategorySlug | null {
  return categorizeSlug(description) ?? issuerSlug(issuerCategory);
}

/** "trader joe" → "Trader Joe": a readable merchant name from a rule key. */
export function merchantName(key: string): string {
  return key
    .replace(/(^|[\s/&-])([a-z])/g, (_, sep: string, ch: string) => sep + ch.toUpperCase())
    .replace(/\.([a-z])/gi, (_, ch: string) => "." + ch.toLowerCase());
}
