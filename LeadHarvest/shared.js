/*
 * LeadHarvest ETL core.
 * Pure, dependency-free helpers shared by the page content script and the
 * side-panel console. Everything here is deterministic and idempotent so the
 * same record can be normalised repeatedly without drifting.
 */
(function (root) {
  "use strict";

  const DAYS = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday"
  ];

  const SERVICE_TERMS = [
    "In-store shopping",
    "In-store pick-up",
    "In-store pickup",
    "Kerbside pickup",
    "Delivery",
    "On-site services",
    "Takeaway",
    "Dine-in",
    "Drive-through",
    "Wheelchair-accessible entrance",
    "Wheelchair accessible entrance",
    "Wheelchair-accessible parking",
    "Wheelchair accessible parking",
    "Wheelchair-accessible restroom",
    "Wheelchair accessible restroom",
    "Wheelchair-accessible seating",
    "Wheelchair accessible seating",
    "Gender-neutral toilets",
    "LGBTQ+ friendly",
    "Transgender safe space"
  ];

  const COUNTRY_HINTS = [
    {
      match:
        /\b(india|west bengal|kolkata|calcutta|maharashtra|mumbai|delhi|karnataka|bengaluru|bangalore|tamil nadu|chennai|telangana|hyderabad|gujarat|ahmedabad|rajasthan|jaipur|uttar pradesh|lucknow|madhya pradesh|kerala|kochi|punjab|haryana|bihar|odisha|assam)\b/i,
      code: "91"
    },
    {
      match:
        /\b(united states|usa|u\.s\.a\.|california|texas|new york|florida|washington|illinois|pennsylvania|ohio|georgia)\b/i,
      code: "1"
    },
    {
      match: /\b(united kingdom|uk|england|scotland|wales|london|manchester)\b/i,
      code: "44"
    },
    {
      match: /\b(canada|ontario|quebec|british columbia|toronto|vancouver)\b/i,
      code: "1"
    },
    {
      match: /\b(australia|new south wales|victoria|queensland|sydney|melbourne)\b/i,
      code: "61"
    },
    {
      match: /\b(united arab emirates|uae|dubai|abu dhabi)\b/i,
      code: "971"
    },
    { match: /\b(singapore)\b/i, code: "65" },
    { match: /\b(germany|deutschland|berlin|munich)\b/i, code: "49" },
    { match: /\b(france|paris)\b/i, code: "33" },
    { match: /\b(spain|madrid|barcelona)\b/i, code: "34" },
    { match: /\b(italy|rome|milan)\b/i, code: "39" },
    { match: /\b(brazil|sao paulo|rio de janeiro)\b/i, code: "55" }
  ];

  const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
  const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
  const SEPARATORS = /\s*[·•⋅]\s*/g;
  const STATUS_PREFIX =
    /^(Open 24 hours|Permanently closed|Temporarily closed|Closes soon|Closing soon|Opens soon|Opening soon|Open|Closed)\b/i;

  function asString(value) {
    return value == null ? "" : String(value);
  }

  function cleanText(value) {
    return asString(value)
      .replace(ZERO_WIDTH, "")
      .replace(CONTROL, " ")
      .replace(/\u00A0/g, " ")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t\f\v]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function cleanLine(value) {
    return cleanText(value).replace(/\s+/g, " ").trim();
  }

  function stripPrefix(value, prefixes) {
    let out = cleanLine(value);
    for (const prefix of prefixes) {
      const pattern = new RegExp("^" + prefix + "\\s*[:\\-]?\\s*", "i");
      if (pattern.test(out)) {
        out = out.replace(pattern, "");
        break;
      }
    }
    return out.trim();
  }

  function cleanName(value) {
    let name = cleanLine(value)
      .replace(/\s*[·•⋅]\s*(Visited link|Visited|Saved|Sponsored)\s*$/i, "")
      .replace(/\s*\((?:Visited|Saved)\)\s*$/i, "")
      .trim();
    const parts = name.split(SEPARATORS).map(cleanLine).filter(Boolean);
    if (parts.length > 1) {
      const unique = [];
      for (const part of parts) {
        if (!unique.some((item) => item.toLowerCase() === part.toLowerCase())) {
          unique.push(part);
        }
      }
      if (unique.length === 1) name = unique[0];
      else if (unique[0] && unique[0].length >= 3) name = unique[0];
    }
    return name;
  }

  function normalizeCategory(value) {
    const first = cleanLine(value).split(SEPARATORS)[0] || "";
    return first.replace(/^[-,;|/]+|[-,;|/]+$/g, "").trim();
  }

  function normalizeCategories(value) {
    const list = Array.isArray(value) ? value : asString(value).split(SEPARATORS);
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const category = normalizeCategory(item);
      const key = category.toLowerCase();
      if (category && !seen.has(key)) {
        seen.add(key);
        out.push(category);
      }
    }
    return out;
  }

  function normalizeAddress(value) {
    let address = stripPrefix(value, ["Address", "Location"]);
    address = cleanLine(address)
      .replace(SEPARATORS, ", ")
      .replace(/\s*,\s*/g, ", ")
      .replace(/(,\s*){2,}/g, ", ")
      .replace(/^[,\s]+|[,\s]+$/g, "");
    return address;
  }

  function normalizeRating(value) {
    if (value == null || value === "") return null;
    const match = asString(value).replace(/,/g, ".").match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const rating = Number(match[0]);
    if (!Number.isFinite(rating) || rating < 0 || rating > 5) return null;
    return Math.round(rating * 10) / 10;
  }

  function normalizeReviews(value) {
    if (value == null || value === "") return null;
    let raw = asString(value).trim().replace(/\s+/g, "").replace(/,/g, "");
    let multiplier = 1;
    if (/k$/i.test(raw)) {
      multiplier = 1000;
      raw = raw.replace(/k$/i, "");
    } else if (/m$/i.test(raw)) {
      multiplier = 1000000;
      raw = raw.replace(/m$/i, "");
    } else if (/lakh$/i.test(raw)) {
      multiplier = 100000;
      raw = raw.replace(/lakh$/i, "");
    }
    const number = parseFloat(raw);
    if (!Number.isFinite(number) || number < 0) return null;
    return Math.round(number * multiplier);
  }

  function inferCountryCode(context) {
    const text = asString(context);
    for (const hint of COUNTRY_HINTS) {
      if (hint.match.test(text)) return hint.code;
    }
    return "";
  }

  function normalizePhone(value, context) {
    const raw = stripPrefix(value, ["Phone", "Mobile", "Tel", "Telephone", "Call"]);
    if (!raw) return { phone: "", phoneDigits: "", phoneE164: "" };
    const plus = /^\s*\+/.test(raw);
    const digits = raw.replace(/\D/g, "");
    const display = cleanLine(raw)
      .replace(/[^\d+()\-\s.]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    let e164 = "";
    if (plus && digits.length >= 8 && digits.length <= 15) {
      e164 = "+" + digits;
    } else if (digits.length >= 10 && digits.length <= 15) {
      const country = inferCountryCode(context);
      if (country) {
        let local = digits;
        if (local.length === 11 && local.startsWith("0")) local = local.slice(1);
        if (local.length === 10) e164 = "+" + country + local;
        else if (local.startsWith(country)) e164 = "+" + local;
      }
    }
    return { phone: display || raw, phoneDigits: digits, phoneE164: e164 };
  }

  function canonicalStatus(value) {
    const lower = cleanLine(value).toLowerCase();
    if (!lower) return "unknown";
    if (/open 24 hours|24 hours|open 24/.test(lower)) return "open_24h";
    if (/permanently closed|temporarily closed/.test(lower)) return "closed";
    if (/closes soon|closing soon/.test(lower)) return "closes_soon";
    if (/opens soon|opening soon/.test(lower)) return "opens_soon";
    if (/^open\b/.test(lower)) return "open";
    if (/^closed\b/.test(lower)) return "closed";
    return "unknown";
  }

  function normalizeStatus(value) {
    const text = cleanLine(value);
    return { status: canonicalStatus(text), statusText: text };
  }

  function todayHoursFromStatus(value) {
    const parts = cleanLine(value)
      .split(SEPARATORS)
      .map((part) => cleanLine(part))
      .filter(Boolean);
    if (parts.length < 2) return "";
    const rest = parts
      .slice(1)
      .filter((part) => !/^\+?\d[\d\s().-]{6,}\d$/.test(part));
    return rest.join(" · ");
  }

  function normalizeDay(value) {
    const text = cleanLine(value).replace(/day$/i, "").toLowerCase();
    if (!text) return "";
    for (const day of DAYS) {
      if (day.toLowerCase().startsWith(text.slice(0, 3))) return day;
    }
    return "";
  }

  function normalizeWeeklyHours(value) {
    const out = {};
    if (!value) return out;

    const add = (dayValue, hoursValue) => {
      const day = normalizeDay(dayValue);
      if (!day) return;
      const hours = cleanLine(hoursValue) || "Closed";
      out[day] = hours;
    };

    if (Array.isArray(value)) {
      for (const item of value) {
        if (!item) continue;
        if (typeof item === "string") {
          const match = item.match(/^([A-Za-z]+)\s*[:,]?\s*(.+)$/);
          if (match) add(match[1], match[2]);
        } else if (typeof item === "object") {
          add(item.day || item.name || "", item.hours || item.text || item.value || "");
        }
      }
      return out;
    }

    if (typeof value === "object") {
      if (value.day || value.name) {
        add(
          value.day || value.name,
          value.hours || value.text || value.value || ""
        );
        return out;
      }
      for (const key of Object.keys(value)) add(key, value[key]);
      return out;
    }

    const text = asString(value).replace(/\r/g, "");
    const lines = text.split(/\n|;/).map(cleanLine).filter(Boolean);
    for (const line of lines) {
      const match = line.match(/^([A-Za-z]+)\s*[:,]?\s*(.+)$/);
      if (match) add(match[1], match[2]);
    }
    return out;
  }

  function weeklyHoursToString(value) {
    const hours = normalizeWeeklyHours(value);
    return DAYS.filter((day) => hours[day])
      .map((day) => day + ": " + hours[day])
      .join("; ");
  }

  function normalizeUrl(value, base) {
    const raw = cleanLine(value);
    if (!raw || /^(javascript|data|blob):/i.test(raw)) return "";
    try {
      return new URL(raw, base || undefined).href;
    } catch {
      return "";
    }
  }

  function normalizeWebsite(value, base) {
    const url = normalizeUrl(value, base);
    if (!url) return "";
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) return "";
      if (
        /(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) &&
        /^\/url\/?$/.test(parsed.pathname)
      ) {
        const target =
          parsed.searchParams.get("q") || parsed.searchParams.get("url");
        if (target) {
          try {
            const unwrapped = new URL(target);
            if (/^https?:$/.test(unwrapped.protocol)) return unwrapped.href;
          } catch {
            /* keep the original Google URL */
          }
        }
      }
      parsed.hash = "";
      return parsed.href;
    } catch {
      return "";
    }
  }

  function parseCoords(href) {
    const text = asString(href);
    let match = text.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    if (!match) match = text.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (!match) return { latitude: null, longitude: null };
    const latitude = Number(match[1]);
    const longitude = Number(match[2]);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return { latitude: null, longitude: null };
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return { latitude: null, longitude: null };
    }
    return {
      latitude: Math.round(latitude * 1e7) / 1e7,
      longitude: Math.round(longitude * 1e7) / 1e7
    };
  }

  function parsePlaceId(href) {
    const text = asString(href);
    const hex = text.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i);
    if (hex) return { placeId: hex[1], featureId: hex[1] };
    const chij = text.match(/\b(ChIJ[0-9A-Za-z_-]{10,})\b/);
    if (chij) return { placeId: chij[1], featureId: "" };
    const dataId = text.match(/[?&]place_id=([^&]+)/);
    if (dataId) {
      try {
        return { placeId: decodeURIComponent(dataId[1]), featureId: "" };
      } catch {
        return { placeId: dataId[1], featureId: "" };
      }
    }
    return { placeId: "", featureId: "" };
  }

  function parseSearchQuery(href, fallback) {
    const text = asString(href);
    const matches = Array.from(text.matchAll(/!1s([^!]+)/g)).map((match) => match[1]);
    for (const raw of matches) {
      let value = raw;
      try {
        value = decodeURIComponent(value.replace(/\+/g, " "));
      } catch {
        value = value.replace(/\+/g, " ");
      }
      if (/^0x[0-9a-f]+:0x[0-9a-f]+$/i.test(value)) continue;
      if (/^ChIJ/i.test(value)) continue;
      const cleaned = cleanLine(value);
      if (cleaned.length >= 2 && /[a-z]/i.test(cleaned)) return cleaned;
    }
    return cleanLine(fallback);
  }

  function normalizeServices(value) {
    const list = Array.isArray(value) ? value : asString(value).split(/[·•⋅,\n]/);
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const text = cleanLine(item);
      if (!text || text.length > 60) continue;
      const key = text.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(text);
      }
    }
    return out;
  }

  function normalizeSnippet(value) {
    let text = cleanLine(value).replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
    if (text.length > 240) text = text.slice(0, 237).trimEnd() + "…";
    return text;
  }

  function slugify(value, fallback) {
    return (
      cleanLine(value)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80) || fallback || "leads"
    );
  }

  function dedupeKey(place) {
    if (!place) return "";
    if (place.placeId) return "pid:" + cleanLine(place.placeId).toLowerCase();
    const url = cleanLine(place.mapsUrl);
    if (url && /\/maps\/place\//.test(url)) {
      const parsed = parsePlaceId(url);
      if (parsed.placeId) return "pid:" + parsed.placeId.toLowerCase();
      return "url:" + url.toLowerCase();
    }
    const name = cleanLine(place.name);
    const address = cleanLine(place.address);
    if (!name && !address) return "";
    return "name:" + name.toLowerCase() + "|" + address.toLowerCase();
  }

  function detectAnomalies(place) {
    const issues = [];
    if (!place.name) issues.push("missing_name");
    if (!place.category) issues.push("missing_category");
    if (!place.address) issues.push("missing_address");
    else if (/…|\.\.\.$/.test(place.address)) issues.push("address_truncated");
    if (place.rating == null) issues.push("missing_rating");
    if (place.reviews == null) issues.push("missing_reviews");
    if (place.rating != null && (place.rating < 1 || place.rating > 5)) {
      issues.push("suspicious_rating");
    }
    if (place.reviews === 0) issues.push("zero_reviews");
    if (!place.todayHours && !place.weeklyHoursText) issues.push("missing_hours");
    if (!place.phone && !place.website) issues.push("missing_contact");
    if (!place.phone) issues.push("missing_phone");
    if (!place.website) issues.push("missing_website");
    if (
      place.phoneDigits &&
      (place.phoneDigits.length < 7 || place.phoneDigits.length > 15)
    ) {
      issues.push("suspicious_phone");
    }
    if (place.website && !/^https?:\/\//i.test(place.website)) {
      issues.push("invalid_website");
    }
    if (place.latitude == null || place.longitude == null) {
      issues.push("missing_coordinates");
    } else {
      if (place.latitude < -90 || place.latitude > 90) {
        issues.push("invalid_latitude");
      }
      if (place.longitude < -180 || place.longitude > 180) {
        issues.push("invalid_longitude");
      }
    }
    if (!place.placeId) issues.push("missing_place_id");
    if (place.status === "unknown") issues.push("unknown_status");
    if (place.name && place.name.length > 160) issues.push("name_too_long");
    if (place.address && place.address.length > 400) issues.push("address_too_long");
    return issues;
  }

  function confidenceScore(place) {
    const weights = {
      name: 18,
      address: 14,
      rating: 12,
      reviews: 10,
      phone: 12,
      website: 12,
      category: 8,
      hours: 6,
      coordinates: 5,
      placeId: 3
    };
    let score = 0;
    if (place.name) score += weights.name;
    if (place.address) score += weights.address;
    if (place.rating != null) score += weights.rating;
    if (place.reviews != null) score += weights.reviews;
    if (place.phone) score += weights.phone;
    if (place.website) score += weights.website;
    if (place.category) score += weights.category;
    if (place.todayHours || place.weeklyHoursText) score += weights.hours;
    if (place.latitude != null && place.longitude != null) {
      score += weights.coordinates;
    }
    if (place.placeId) score += weights.placeId;
    return Math.max(0, Math.min(100, score));
  }

  function normalizePlace(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const href = source.mapsUrl || source.href || source.url || "";
    const coords = parseCoords(href);
    const ids = parsePlaceId(href);
    const categories = normalizeCategories(
      source.categories || source.category || ""
    );
    const phone = normalizePhone(
      source.phone || source.phoneText || source.phoneE164 || "",
      [source.address, source.website, source.name].filter(Boolean).join(" ")
    );
    const status = source.statusText
      ? normalizeStatus(source.statusText)
      : { status: canonicalStatus(source.status), statusText: cleanLine(source.status) };
    const weeklyHours = normalizeWeeklyHours(source.weeklyHours || source.hours || "");
    const name = cleanName(source.name || source.title || "");
    const address = normalizeAddress(source.address || source.fullAddress || "");
    const website = normalizeWebsite(source.website || source.websiteUrl || "", href);
    const placeId = cleanLine(source.placeId || ids.placeId);
    const featureId = cleanLine(
      source.featureId ||
        ids.featureId ||
        (/^0x[0-9a-f]+:0x[0-9a-f]+$/i.test(placeId) ? placeId : "")
    );
    const rating = normalizeRating(source.rating);
    const reviews = normalizeReviews(source.reviews || source.reviewCount);
    const services = normalizeServices(source.services);
    const snippet = normalizeSnippet(source.snippet);
    const plusCode = stripPrefix(source.plusCode || "", ["Plus code", "Plus Code", "Code"]);
    const priceLevel = cleanLine(source.priceLevel || source.price || "");

    const out = {
      placeId,
      featureId,
      name,
      category: categories[0] || "",
      categories,
      rating,
      reviews,
      status: status.status,
      statusText: status.statusText,
      todayHours: cleanLine(
        source.todayHours ||
          source.hoursText ||
          todayHoursFromStatus(status.statusText) ||
          (status.status === "open_24h" ? "Open 24 hours" : "")
      ),
      weeklyHours,
      weeklyHoursText: weeklyHoursToString(weeklyHours),
      phone: phone.phone,
      phoneDigits: phone.phoneDigits,
      phoneE164: phone.phoneE164,
      website,
      address,
      plusCode,
      priceLevel,
      services,
      snippet,
      latitude: coords.latitude,
      longitude: coords.longitude,
      mapsUrl: href ? normalizeUrl(href) : "",
      searchQuery: cleanLine(source.searchQuery || ""),
      enriched: !!source.enriched,
      enrichError: cleanLine(source.enrichError || ""),
      source: cleanLine(source.source || "quick"),
      scrapedAt: source.scrapedAt || new Date().toISOString()
    };
    out.anomalies = detectAnomalies(out);
    out.confidence = confidenceScore(out);
    out.dedupeKey = dedupeKey(out);
    return out;
  }

  function mergePlace(existing, incoming) {
    const a = existing || {};
    const b = incoming || {};
    const pick = (field) => {
      const next = b[field];
      const prev = a[field];
      if (next == null || next === "") return prev;
      if (prev == null || prev === "") return next;
      if (b.enriched && !a.enriched) return next;
      return prev;
    };

    const merged = { ...a, ...b };
    const nameA = cleanName(a.name);
    const nameB = cleanName(b.name);
    merged.name =
      b.enriched && !a.enriched
        ? nameB || nameA
        : nameA.length >= nameB.length
          ? nameA
          : nameB;
    merged.address =
      normalizeAddress(b.address).length > normalizeAddress(a.address).length
        ? normalizeAddress(b.address)
        : normalizeAddress(a.address);
    merged.category = b.category || a.category || "";
    merged.categories = Array.from(
      new Set([...(a.categories || []), ...(b.categories || [])])
    );
    merged.rating = b.rating != null ? b.rating : a.rating;
    merged.reviews =
      b.reviews != null && (a.reviews == null || b.reviews >= a.reviews)
        ? b.reviews
        : a.reviews;
    merged.phone = pick("phone");
    merged.phoneDigits = pick("phoneDigits");
    merged.phoneE164 = pick("phoneE164");
    merged.website = pick("website");
    merged.plusCode = pick("plusCode");
    merged.priceLevel = pick("priceLevel");
    merged.status = b.status && b.status !== "unknown" ? b.status : a.status || "unknown";
    merged.statusText =
      (b.statusText || "").length >= (a.statusText || "").length
        ? b.statusText || a.statusText || ""
        : a.statusText;
    merged.todayHours = pick("todayHours");
    merged.weeklyHours = { ...(a.weeklyHours || {}), ...(b.weeklyHours || {}) };
    merged.weeklyHoursText =
      weeklyHoursToString(merged.weeklyHours) ||
      b.weeklyHoursText ||
      a.weeklyHoursText ||
      "";
    merged.services = Array.from(
      new Set([...(a.services || []), ...(b.services || [])])
    );
    merged.snippet = pick("snippet");
    merged.latitude = b.latitude != null ? b.latitude : a.latitude;
    merged.longitude = b.longitude != null ? b.longitude : a.longitude;
    merged.mapsUrl = pick("mapsUrl");
    merged.searchQuery = pick("searchQuery");
    merged.enriched = !!(a.enriched || b.enriched);
    merged.enrichError = b.enrichError ||
      (b.enriched && b.source === "detail" ? "" : a.enrichError || "");
    const rank = { detail: 4, "detail-error": 3, panel: 2, quick: 1 };
    merged.source =
      (rank[b.source] || 0) >= (rank[a.source] || 0)
        ? b.source || a.source || "quick"
        : a.source || "quick";
    merged.scrapedAt = a.scrapedAt || b.scrapedAt || new Date().toISOString();
    merged.anomalies = detectAnomalies(merged);
    merged.confidence = confidenceScore(merged);
    merged.dedupeKey = dedupeKey(merged);
    return merged;
  }

  function findPlaceKey(map, place) {
    if (!place || !place.dedupeKey) return "";
    if (map.has(place.dedupeKey)) return place.dedupeKey;
    const pid = (place.placeId || "").toLowerCase();
    for (const [key, row] of map) {
      if (pid && row.placeId && row.placeId.toLowerCase() === pid) return key;
      if (place.mapsUrl && row.mapsUrl) {
        const pa = parsePlaceId(place.mapsUrl).placeId.toLowerCase();
        const pb = parsePlaceId(row.mapsUrl).placeId.toLowerCase();
        if (pa && pb) {
          if (pa === pb) return key;
        } else {
          try {
            const ua = new URL(place.mapsUrl);
            const ub = new URL(row.mapsUrl);
            if (ua.origin === ub.origin && ua.pathname === ub.pathname) {
              return key;
            }
          } catch {
            /* ignore malformed URLs */
          }
        }
      }
      if (
        (!pid || !row.placeId) &&
        place.name &&
        row.name &&
        place.name.toLowerCase() === row.name.toLowerCase() &&
        place.address &&
        row.address &&
        place.address.toLowerCase() === row.address.toLowerCase()
      ) {
        return key;
      }
    }
    return "";
  }

  function dedupePlaces(list) {
    const map = new Map();
    for (const raw of list || []) {
      const place = normalizePlace(raw);
      if (!place.dedupeKey) continue;
      const existingKey = findPlaceKey(map, place);
      const key = existingKey || place.dedupeKey;
      if (map.has(key)) {
        const merged = mergePlace(map.get(key), place);
        const finalKey = merged.dedupeKey;
        if (key !== finalKey) map.delete(key);
        map.set(finalKey, merged);
      } else {
        map.set(key, place);
      }
    }
    return Array.from(map.values());
  }

  function csvEscape(value) {
    const text = value == null ? "" : String(value);
    if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  const CSV_COLUMNS = [
    ["name", "name"],
    ["category", "category"],
    ["categories", "categories"],
    ["rating", "rating"],
    ["reviews", "reviews"],
    ["status", "status"],
    ["statusText", "status_text"],
    ["todayHours", "today_hours"],
    ["weeklyHoursText", "weekly_hours"],
    ["phone", "phone"],
    ["phoneE164", "phone_e164"],
    ["phoneDigits", "phone_digits"],
    ["website", "website"],
    ["address", "address"],
    ["plusCode", "plus_code"],
    ["priceLevel", "price_level"],
    ["services", "services"],
    ["snippet", "snippet"],
    ["latitude", "latitude"],
    ["longitude", "longitude"],
    ["placeId", "place_id"],
    ["featureId", "feature_id"],
    ["mapsUrl", "maps_url"],
    ["searchQuery", "search_query"],
    ["confidence", "confidence"],
    ["anomalies", "anomalies"],
    ["enriched", "enriched"],
    ["source", "source"],
    ["enrichError", "enrich_error"],
    ["scrapedAt", "scraped_at"]
  ];

  function toCSV(rows) {
    const lines = [CSV_COLUMNS.map((column) => column[1]).join(",")];
    for (const row of rows || []) {
      const place = normalizePlace(row);
      lines.push(
        CSV_COLUMNS.map(([key]) => {
          let value = place[key];
          if (Array.isArray(value)) value = value.join("; ");
          if (typeof value === "boolean") value = value ? "true" : "false";
          return csvEscape(value);
        }).join(",")
      );
    }
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  function toJSON(rows) {
    return JSON.stringify(
      (rows || []).map((row) => normalizePlace(row)),
      null,
      2
    );
  }

  function summarize(rows) {
    const list = rows || [];
    const anomalies = {};
    let enriched = 0;
    let totalConfidence = 0;
    for (const row of list) {
      if (row.enriched) enriched += 1;
      totalConfidence += row.confidence || 0;
      for (const issue of row.anomalies || []) {
        anomalies[issue] = (anomalies[issue] || 0) + 1;
      }
    }
    return {
      total: list.length,
      enriched,
      avgConfidence: list.length ? Math.round(totalConfidence / list.length) : 0,
      withPhone: list.filter((row) => row.phone).length,
      withWebsite: list.filter((row) => row.website).length,
      withHours: list.filter((row) => row.todayHours || row.weeklyHoursText).length,
      anomalies
    };
  }

  root.LeadHarvestETL = {
    DAYS,
    SERVICE_TERMS,
    CSV_COLUMNS,
    cleanText,
    cleanLine,
    cleanName,
    stripPrefix,
    normalizePlace,
    normalizeCategory,
    normalizeCategories,
    normalizeAddress,
    normalizeRating,
    normalizeReviews,
    normalizePhone,
    normalizeStatus,
    canonicalStatus,
    todayHoursFromStatus,
    normalizeWeeklyHours,
    normalizeDay,
    weeklyHoursToString,
    normalizeUrl,
    normalizeWebsite,
    normalizeServices,
    normalizeSnippet,
    parseCoords,
    parsePlaceId,
    parseSearchQuery,
    slugify,
    dedupeKey,
    detectAnomalies,
    confidenceScore,
    mergePlace,
    findPlaceKey,
    dedupePlaces,
    csvEscape,
    toCSV,
    toJSON,
    summarize
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.LeadHarvestETL;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
