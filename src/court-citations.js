// Court decisions: recognises a judgment from a page's title and first lines and builds its
// citation in the form the legal citation styles use. Pure text in, plain objects out; no DOM.
// exporter.js uses it (page, PDF viewer and popup), so it must load before that file.
(() => {
  if (globalThis.__huemarkCourts) return;

  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  // U.S. Supreme Court opinions only (reporter alone names the court): "X v. Y" in the title plus a
  // "347 U.S. 483" cite in the title or the first page's text. Anything else stays a generic citation.
  const T6 = [[/\bBoard\b/g, "Bd."], [/\bEducation\b/g, "Educ."], [/\bCompany\b/g, "Co."], [/\bCorporation\b/g, "Corp."], [/\bIncorporated\b/g, "Inc."],
    [/\bDepartment\b/g, "Dep't"], [/\bUniversity\b/g, "Univ."], [/\bNational\b/g, "Nat'l"], [/\bAssociation\b/g, "Ass'n"], [/\bCommission\b/g, "Comm'n"],
    [/\bRailroad\b/g, "R.R."], [/\bGovernment\b/g, "Gov't"], [/\bInternational\b/g, "Int'l"], [/\bUnited States\b(?=.*\bv\b)/g, "United States"]];
  function detectCase(title, head) {
    // The cite must be the page's own: in the title or near the top, not a citation to some other case deeper in the text.
    const citeRe = /\b(\d{1,3})\s+(U\.\s?S\.|S\.\s?Ct\.|L\.\s?Ed\.\s?2d)\s+(\d{1,4})\b(?:[^()]{0,40}\((\d{4})\))?/;
    const cite = citeRe.exec(title) || citeRe.exec(String(head).slice(0, 400));
    const sides = /^(.{2,80}?)\s+v\.?\s+(.{2,100}?)(?:,|\s*\(|\s+[|–—-]\s|\s+\d{1,3}\s+U\.\s?S\.|$)/.exec(title);
    if (!cite || !sides) return null;
    // A fully upper-case caption ("BROWN v. BOARD OF EDUCATION") has no acronyms to protect.
    const shouting = (sides[1] + sides[2]) === (sides[1] + sides[2]).toUpperCase();
    const fix = (s) => {
      let t = s.trim().replace(/^the\s+/i, "");
      // Cornell/Oyez-style captions: "Jane ROE, et al., Appellants," -> "Roe" (no given names, "et al.", party roles, trailing period).
      t = t.replace(/,?\s*(?:et\s+al\.?|and\s+others)\b.*$/i, "").replace(/,?\s*(?:Appellants?|Appellees?|Petitioners?|Respondents?|Plaintiffs?(?:\s+in\s+Error)?|Defendants?(?:\s+in\s+Error)?)\b.*$/i, "");
      const sur = /^(?:[A-Z][a-z]+\.?\s+)+([A-Z]{2,}(?:[-'][A-Z]{2,})*)$/.exec(t.replace(/[.,;\s]+$/, ""));
      if (sur) t = sur[1];
      t = t.replace(/[,;\s]+$/, "");
      // A short all-caps single token is an acronym (NLRB, EEOC, IBM) unless it was a Cornell-style surname.
      if (t === t.toUpperCase() && (sur || shouting || !/^[A-Z]{2,6}$/.test(t))) t = t.toLowerCase().replace(/(^|[\s(-])(\p{L})/gu, (a, b, c) => b + c.toUpperCase()).replace(/\b(Of|The|And|For|In)\b/g, (w) => w.toLowerCase());
      for (const [re, rep] of T6) t = t.replace(re, rep);
      // A final period ends the caption, not an abbreviation ("Wade." but "Ford Motor Co.").
      if (/\.$/.test(t) && !/(?:\b(?:Inc|Co|Corp|Ltd|Bros|Jr|Sr|St|Mt|Dr|Univ|Educ|Dep't|Ass'n|Nat'l|Comm'n|Gov't|Int'l)|\b[A-Z]|R\.R|U\.S)\.$/.test(t)) t = t.slice(0, -1);
      return t;
    };
    const dec = /\bDecided:?\s+[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+(\d{4})/.exec(head);
    return { name: `${fix(sides[1])} v. ${fix(sides[2])}`, cite: `${cite[1]} ${/^U/.test(cite[2]) ? "U.S." : /^S/.test(cite[2]) ? "S. Ct." : "L. Ed. 2d"} ${cite[3]}`, year: cite[4] || (dec ? dec[1] : "") };
  }

  // UK courts (OSCOLA): a neutral citation ("[2017] UKSC 5") in the page text plus "X v Y" in the title.
  // The law-report cite (e.g. "[2005] QB 410") is rarely on the page, and OSCOLA allows the neutral cite alone.
  const UK_NEUTRAL = /\[(\d{4})\]\s+(UKSC|UKHL|UKPC|EWCA\s+(?:Civ|Crim)|EWHC\s+\d+\s+\((?:Admin|Ch|QB|KB|Fam|TCC|Comm|Pat|IPEC|Costs)\)|EWFC\s+\d+|NIQB|NICA|NIKB|NICh|NIFam|CSIH|CSOH|UKUT\s+\d+\s+\((?:IAC|TCC|AAC|LC)\)|UKFTT\s+\d+\s+\((?:TC|GRC)\))(?:\s+(\d+))?/;
  function detectUkCase(title, head) {
    const labelled = /Neutral Citation(?: Number)?\s*:?\s*(\[\d{4}\][^\n]{0,40})/i.exec(head);
    const cite = UK_NEUTRAL.exec(title) || (labelled && UK_NEUTRAL.exec(labelled[1])) || UK_NEUTRAL.exec(head);
    if (!cite) return null;
    // Number position differs: "[2017] UKSC 5" vs "[2016] EWHC 2768 (Admin)".
    const court = cite[2].replace(/\s+/g, " ");
    const num = cite[3] || "";
    if (!/\d/.test(court) && !num) return null;
    let name = title.replace(/\s*[|–—-]\s*(?:Find Case Law|UK Supreme Court|BAILII|The National Archives)\b.*$/i, "")
      .replace(/\s*\[\d{4}\].*$/, "").replace(/\s*\((?:Appellants?|Respondents?|Claimants?|Defendants?|Applicants?)\)/gi, "").trim();
    const sides = /^(.{2,120}?)\s+v\.?\s+(.{2,160})$/.exec(name) || /^(.{2,120}?)\s+v(?=[A-Z])(.{2,160})$/.exec(name);
    if (!sides) return null;
    const trim = (s) => s.replace(/\s*(?:,\s*)?(?:and|&)\s+(?:another|others|anor|ors)\b\.?/gi, "").replace(/\s+/g, " ").trim();
    let a = trim(sides[1]);
    const b = trim(sides[2]);
    // "R (on the application of Miller) v ..." is cited "R (Miller) v ...".
    const app = /^R\s*\(\s*on the application of\s+(.+?)\s*\)$/i.exec(a);
    if (app) a = `R (${trim(app[1])})`;
    else {
      // The National Archives drops the "R (…)" prefix from some titles; take it back from the page text.
      const r = new RegExp(`\\bR\\s*\\(\\s*(?:on the application of\\s+)?(${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})\\s*\\)\\s+v\\b`, "i").exec(head);
      if (r) a = `R (${a})`;
    }
    if (a.length < 2 || b.length < 2) return null;
    return { name: `${a} v ${b}`, cite: `[${cite[1]}] ${court}${num ? " " + num : ""}`.replace(/\s+/g, " "), year: cite[1] };
  }

  // Australia (AGLC4): medium-neutral citation "[2020] HCA 33" plus "X v Y" in the title. Rules from a
  // library copy of AGLC4 (round brackets only for volume-arranged reports, which are not built here).
  const AU_NEUTRAL = /\[((?:19|20)\d{2})\]\s+(HCA|FCAFC|FCA|FCCA|FedCFamC1A|FedCFamC2F|FedCFamC1F|FamCAFC|FamCA|NSWCCA|NSWCA|NSWSC|NSWDC|VSCA|VSC|VCC|QCA|QSC|QDC|WASCA|WASC|SASCFC|SASC|TASSC|TASFC|ACTCA|ACTSC|NTCA|NTSC|AATA|ARTA)\s+(\d{1,5})\b/;
  function detectAuCase(title, head) {
    const labelled = /(?:Medium neutral citation|Neutral citation|Citation)\s*:\s*([^\n]{0,60})/i.exec(head);
    const cite = AU_NEUTRAL.exec(title) || (labelled && AU_NEUTRAL.exec(labelled[1])) || AU_NEUTRAL.exec(head);
    if (!cite) return null;
    const name = title.replace(/\s*[|–—-]\s*(?:AustLII|High Court of Australia|Federal Court of Australia|Judgments?|Decisions?)\b.*$/i, "")
      .replace(/\s*\[(?:19|20)\d{2}\].*$/, "").replace(/\s*\((?:Appellants?|Respondents?|Applicants?|Plaintiffs?|Defendants?)\)/gi, "")
      .replace(/\b(v)\.(?=\s)/g, "$1").replace(/\b(Pty|Ltd|Inc|Co|Corp)\.(?=\s|$|\))/g, "$1").replace(/\s+/g, " ").trim();
    if (!/^.{2,160}?\s+v\s+.{2,200}$/.test(name)) return null;
    return { name, cite: `[${cite[1]}] ${cite[2]} ${cite[3]}` };
  }

  // Canada (McGill Guide): neutral citation "2012 ONCA 321" (year, court, number) plus "X v Y" in the title.
  // Verified from McGill 10th ed. library guides and one Ontario Court of Appeal judgment; SCC pages were unreachable.
  const CA_NEUTRAL = /\b((?:19|20)\d{2})\s+(SCC|CSC|FCA|CAF|FC|CF|TCC|CCI|CMAC|ONCA|ONSC|ONCJ|BCCA|BCSC|BCPC|ABCA|ABKB|ABQB|ABPC|SKCA|SKKB|SKQB|MBCA|MBKB|MBQB|QCCA|QCCS|QCCQ|NSCA|NSSC|NBCA|NBKB|NBQB|PECA|PESC|NLCA|NLSC|NLSCTD|YKCA|YKSC|NWTCA|NWTSC|NUCA|NUCJ)\s+(\d{1,5})\b/;
  function detectCaCase(title, head) {
    const labelled = /(?:Citation|Neutral citation)\s*:\s*([^\n]{0,80})/i.exec(head);
    const cite = CA_NEUTRAL.exec(title) || (labelled && CA_NEUTRAL.exec(labelled[1])) || CA_NEUTRAL.exec(head);
    if (!cite) return null;
    let name = title.replace(/\s+\(CanLII\)/gi, "").replace(/\s*,?\s*(?:19|20)\d{2}\s+[A-Z]{2,8}\s+\d{1,5}\b.*$/, "")
      .replace(/\s*[|–—-]\s*(?:CanLII|Supreme Court|Cour suprême|SCC|Court of Appeal|Judgments?|Decisions?)\b.*$/i, "").trim();
    // "Her Majesty the Queen" and "The King" are written "R"; periods in "v.", "c.", "R." and initials are dropped.
    name = name.replace(/^(?:Her Majesty the Queen|His Majesty the King|The Queen|The King|Regina|Rex)\b/i, "R")
      .replace(/\b(v|c|R)\.(?=\s|$)/g, "$1")
      .replace(/\b(?:[A-Z]\.){2,}/g, (x) => x.replace(/\./g, ""))
      .replace(/\b(Ltd|Inc|Corp|Co|Ltée)\.(?=\s|$|,)/g, "$1")
      .replace(/\s+/g, " ").trim();
    const sides = /^(.{1,160}?)\s+(v|c)\s+(.{1,200})$/.exec(name);
    if (!sides) return null;
    return { name, cite: `${cite[1]} ${cite[2]} ${cite[3]}` };
  }

  // India: reporter cites printed in the judgment header ("(1973) 4 SCC 225", "2017 (10) SCC 1", "AIR 1973 SC 1461")
  // or the Supreme Court neutral cite ("2024 INSC 746", introduced by the Court's notice of 6 July 2023, which leads when
  // present). No authoritative Indian citation guide was verified for the rest: it is the common practice
  // "Party v Party, 2024 INSC 746, (year) vol SCC page". Indian Kanoon titles read "X vs Y on 24 April, 1973".
  const IN_SCC = /(?:\((\d{4})\)\s*(\d{1,3})|\b(\d{4})\s*\(?(\d{1,3})\)?)\s+SCC\s+(\d{1,4})\b(?!\s*Online)/;
  const IN_AIR = /\bAIR\s+(\d{4})\s+(?:SUPREME COURT|SC)(?:\s*\((?:CIV|CRI|CRL)\))?\s+(\d{1,4})\b/i;
  const IN_NEUTRAL = /\b(\d{4})\s*(?::\s*)?INSC(?:\s*:\s*|\s+)(\d{1,5})\b/;
  // Indian Kanoon's own header form: "1978 AIR 597" and "1978 SCC (1) 248".
  const IN_SCC_KANOON = /\b(\d{4})\s+SCC\s*\((\d{1,3})\)\s*(\d{1,4})\b/;
  const IN_AIR_KANOON = /\b(\d{4})\s+AIR\s+(\d{1,4})\b/;
  function detectInCase(title, head) {
    const text = `${title} ${head}`;
    const k = IN_SCC_KANOON.exec(text);
    const scc = IN_SCC.exec(text) || (k && [k[0], k[1], k[2], undefined, undefined, k[3]]);
    const ka = IN_AIR_KANOON.exec(text);
    const air = IN_AIR.exec(text) || (ka && [ka[0], ka[1], ka[2]]);
    const neu = IN_NEUTRAL.exec(text);
    const parts = [];
    if (scc) parts.push(`(${scc[1] || scc[3]}) ${scc[2] || scc[4]} SCC ${scc[5]}`);
    else if (air && !neu) parts.push(`AIR ${air[1]} SC ${air[2]}`);
    // The Supreme Court's neutral citation (notice of 6 July 2023) leads; SCC / AIR follow as parallel cites.
    if (neu) parts.unshift(`${neu[1]} INSC ${neu[2]}`);
    if (!parts.length) return null;
    let name = title.replace(/\s*[|–—-]\s*(?:Indian Kanoon|Supreme Court of India|SCC Online|Judgments?)\b.*$/i, "")
      .replace(/^Indian Kanoon\s*[-–—]\s*/i, "")
      .replace(/\s+on\s+\d{1,2}\s+[A-Za-z]+,?\s+\d{4}\s*$/, "")
      .replace(/\s*(?:,\s*)?\b(?:19|20)\d{2}\s*(?::\s*)?INSC.*$/, "").replace(/\s*\(\d{4}\)\s*\d+\s+SCC.*$/, "")
      .replace(/\s*(?:\.{2,}|…)\s*/g, " ").replace(/\s*(?:,\s*)?(?:and|&)\s+(?:anr|ors|others|another)\b\.?/gi, "")
      .replace(/\s+(?:vs?|versus)\.?\s+/i, " v ").replace(/\s+/g, " ").trim();
    const sides = /^(.{2,160}?) v (.{2,200})$/.exec(name);
    if (!sides) return null;
    // Indian Kanoon prints "State Of Kerala": small words go back to lower case; "K.S.Puttaswamy(Retd)" gets its spaces.
    const fix = (s) => s.replace(/\.(?=[A-Z][a-z])/g, ". ").replace(/([a-z])\(/g, "$1 (")
      .replace(/(\S)\s+(Of|The|And|For|In|On|At)\b/g, (a, b, w) => `${b} ${w.toLowerCase()}`);
    const year = (scc && (scc[1] || scc[3])) || (air && air[1]) || (neu && neu[1]) || "";
    return { name: `${fix(sides[1])} v ${fix(sides[2])}`, cite: parts.join(", "), year, hasReporter: !!(scc || air) };
  }

  // Germany: "BGH, Beschl. v. 01.12.2020 – XI ZR 526/19" (illustrative shape only, not a checked real decision; court, decision type, date, Aktenzeichen). Titles often
  // carry no parties, so detection keys on the court name + Aktenzeichen; BVerfGE adds "BVerfGE 65, 1". The standard
  // German form is UNVERIFIED against an official guide (common practice). No italics, no in-text marker.
  const DE_COURTS = [[/\b(?:BVerfG|Bundesverfassungsgericht)\b/, "BVerfG"], [/\b(?:BGH|Bundesgerichtshof)\b/, "BGH"],
    [/\b(?:BVerwG|Bundesverwaltungsgericht)\b/, "BVerwG"], [/\b(?:BAG|Bundesarbeitsgericht)\b/, "BAG"],
    [/\b(?:BFH|Bundesfinanzhof)\b/, "BFH"], [/\b(?:BSG|Bundessozialgericht)\b/, "BSG"], [/\b(?:BPatG|Bundespatentgericht)\b/, "BPatG"]];
  const DE_MONTHS = ["januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"];
  const DE_AZ_VERF = /\b([12] Bv[A-Z]{1,2}) (\d{1,5}(?:, \d{1,5})*)\/(\d{2})\b/;
  const DE_AZ_BGH = /\b([IVX]{1,5}a?) ([A-Z][A-Za-z]{1,3}) (\d{1,4}(?:, \d{1,4})*)\/(\d{2})\b/;
  function detectDeCase(title, head) {
    const text = `${title} ${head}`;
    let court = "";
    for (const [re, abbr] of DE_COURTS) if (re.test(text)) { court = abbr; break; }
    const verf = DE_AZ_VERF.exec(text);
    const bgh = DE_AZ_BGH.exec(text);
    const rep = /\bBVerfGE\s+(\d{1,3}),\s*(\d{1,4})\b/.exec(text);
    if (!court && rep) court = "BVerfG";
    if (!court || !(verf || bgh || rep)) return null;
    const az = verf ? `${verf[1]} ${verf[2]}/${verf[3]}` : bgh ? `${bgh[1]} ${bgh[2]} ${bgh[3]}/${bgh[4]}` : "";
    let date = "";
    const dm = /\b(\d{1,2})\.\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})\b/.exec(text);
    if (dm) date = `${dm[1].padStart(2, "0")}.${String(DE_MONTHS.indexOf(dm[2].toLowerCase()) + 1).padStart(2, "0")}.${dm[3]}`;
    else { const n = /\b(\d{2})\.(\d{2})\.((?:19|20)\d{2})\b/.exec(text); if (n) date = `${n[1]}.${n[2]}.${n[3]}`; }
    // The first decision-type word wins: a Beschluss often mentions the lower court's Urteil further down.
    const ty = /\b(Urteil|Urt\.|Beschluss|Beschl\.|Gerichtsbescheid|Vorlagebeschluss)/.exec(text);
    const kind = !ty ? "Entsch." : /^U/.test(ty[1]) ? "Urt." : /^G/.test(ty[1]) ? "Gerichtsbescheid" : "Beschl.";
    const repTxt = rep ? `BVerfGE ${rep[1]}, ${rep[2]}` : "";
    let cite = `${court}, ${kind}${date ? ` v. ${date}` : ""}${az ? ` – ${az}` : ""}`;
    if (!az && !date) cite = court;
    if (repTxt) cite = az || date ? `${cite}, ${repTxt}` : repTxt;
    return { cite, year: date ? date.slice(-4) : "" };
  }

  // Austria: "VfGH 14.3.2018, G 227/2017" (court, date without leading zeros, Geschäftszahl). Court names/abbreviations
  // are required for VfGH/VwGH/OGH/BVwG/BFG; the Geschäftszahl shape alone is enough for OGH and VwGH. UNVERIFIED
  // against an official guide (common practice). BVwG is matched by abbreviation only: the full name is also German.
  const AT_COURTS = [[/\b(?:VfGH|Vfgh|Verfassungsgerichtshof)\b/, "VfGH"], [/\b(?:VwGH|Vwgh|Verwaltungsgerichtshof)\b/, "VwGH"],
    [/\b(?:OGH|Oberster Gerichtshof|Oberste Gerichtshof)\b/, "OGH"], [/\bBVwG\b/, "BVwG"], [/\b(?:BFG|Bundesfinanzgericht)\b/, "BFG"]];
  // The space after the letter is optional and the year may have two digits (jusline.at prints "B476/90").
  const AT_GZ_VFGH = /\b((?:KR|SV|WI|[GVBEAWF]) ?\d{1,4}\/(?:\d{4}|\d{2}))(?:-\d+)?\b/;
  const AT_GZ_OGH = /\b(\d{1,2} (?:ObA|ObS|ObSch|Ob|Os|Nc|Ok|Nd|Ra) \d{1,4}\/\d{2}[a-z])\b/;
  const AT_GZ_VWGH = /\b((?:Ra|Ro|Fr|Ko|Zl) \d{4}\/\d{2}\/\d{4}|\d{4}\/\d{2}\/\d{4})\b/;
  const AT_GZ_BFG = /\b(RV|RS|RM|RD|RE|RN) \/\d{4}\/\d{4}\b/;
  function detectAtCase(title, head) {
    const text = `${title} ${head}`;
    let court = "";
    for (const [re, abbr] of AT_COURTS) if (re.test(text)) { court = abbr; break; }
    const ogh = AT_GZ_OGH.exec(text), vwgh = AT_GZ_VWGH.exec(text), vfgh = AT_GZ_VFGH.exec(text);
    if (!court && ogh) court = "OGH";
    if (!court && vwgh && /[A-Za-z]/.test(vwgh[1])) court = "VwGH";
    if (!court) return null;
    const gz = court === "OGH" ? ogh && ogh[1] : court === "VwGH" ? vwgh && vwgh[1] : court === "VfGH" ? vfgh && vfgh[1].replace(/^([A-Z]+)(?=\d)/, "$1 ") : null;
    if (!gz) return null;
    let date = "";
    const dm = /\b(\d{1,2})\.\s*(Jänner|Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})\b/.exec(text);
    const iso = /\b((?:19|20)\d{2})\/(\d{1,2})\/(\d{1,2})\b/.exec(title); // jusline title: "1991/6/26" is the decision date, body dates are not
    if (iso) date = `${+iso[3]}.${+iso[2]}.${iso[1]}`;
    else if (dm) { const mi = DE_MONTHS.indexOf(dm[2].toLowerCase().replace("jänner", "januar")) + 1; date = `${+dm[1]}.${mi}.${dm[3]}`; }
    else { const n = /\b(\d{1,2})\.(\d{1,2})\.((?:19|20)\d{2})\b/.exec(text); if (n) date = `${+n[1]}.${+n[2]}.${n[3]}`; }
    return { cite: date ? `${court} ${date}, ${gz}` : `${court}, ${gz}`, year: date ? date.slice(-4) : "" };
  }

  // Switzerland: published "BGE 144 V 50" (French "ATF", Italian "DTF"); unpublished "Urteil 1C_289/2016 vom 1. Juli 2016"
  // (French "arrêt 9C_654/2007 du 28 janvier 2008"). The Federal Court's German citation rules (Zitierregeln 2013) give
  // "Urteil (des Bundesgerichts) 9C_654/2007 vom 28. Januar 2008"; the French form is UNVERIFIED. Language follows the
  // page: ATF/arrêt/French month = fr. Markers such as "zur Publikation vorgesehen" are not produced.
  const FR_MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  const frDate = (text) => {
    const dm = /\b(\d{1,2}|1er)\s+(janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)\s+(\d{4})\b/i.exec(text);
    if (dm) { const k = dm[2].toLowerCase().replace("fevrier", "février").replace("aout", "août").replace("decembre", "décembre"); return { d: parseInt(dm[1], 10), m: FR_MONTHS.indexOf(k) + 1, y: +dm[3] }; }
    const n = /\b(\d{1,2})[./](\d{1,2})[./]((?:19|20)\d{2})\b/.exec(text);
    return n ? { d: +n[1], m: +n[2], y: +n[3] } : null;
  };
  function detectChCase(title, head) {
    const text = `${title} ${head}`;
    const bge = /\b(BGE|ATF|DTF)\s+(\d{1,3})\s+(I{1,3}[ab]?|IV|V|Ia|Ib)\s+(\d{1,4})\b/.exec(text);
    const dock = /\b(\d[A-Z][_.]\d{1,4}\/\d{4})\b/.exec(text);
    if (!bge && !dock) return null;
    const fr = /\b(?:ATF|arrêt|Tribunal fédéral)\b/.test(text) || (bge && bge[1] === "ATF");
    const de = /\b(?:BGE|Urteil|Bundesgericht)\b/.test(text);
    const lang = fr && !de ? "fr" : "de";
    // An unpublished decision page (docket in the title or opening text) often cites BGE precedents in its body:
    // the page's own docket wins unless the BGE itself is in the title or opening text too.
    const opening = `${title} ${head.slice(0, 300)}`;
    const ownDock = dock && opening.includes(dock[1]);
    const ownBge = bge && opening.includes(bge[0]);
    if (bge && (ownBge || !ownDock)) return { cite: `${bge[1]} ${bge[2]} ${bge[3]} ${bge[4]}`, year: "" };
    if (!dock) return null;
    let date = null;
    const dm = /\b(\d{1,2})\.\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})\b/.exec(text);
    if (dm) date = { d: +dm[1], m: DE_MONTHS.indexOf(dm[2].toLowerCase()) + 1, y: +dm[3] };
    else date = frDate(text);
    const when = !date ? "" : lang === "fr" ? ` du ${date.d === 1 ? "1er" : date.d} ${FR_MONTHS[date.m - 1]} ${date.y}`
      : ` vom ${date.d}. ${["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"][date.m - 1]} ${date.y}`;
    return { cite: `${lang === "fr" ? "arrêt" : "Urteil (des Bundesgerichts)"} ${dock[1]}${when}`, year: date ? String(date.y) : "" };
  }

  // France: "CE, 5e ch., 5 juillet 2022, n° 452804", "Cons. const., déc. n° 2018-768 QPC, 21 mars 2019",
  // "Cass. civ. 1re, 31 janvier 2019, n° 17-28.605". Common practice, UNVERIFIED against an official guide.
  function detectFrCase(title, head) {
    const text = `${title} ${head}`;
    const date = frDate(text);
    const when = date ? `${date.d === 1 ? "1er" : date.d} ${FR_MONTHS[date.m - 1]} ${date.y}` : "";
    const yr = date ? String(date.y) : "";
    const cc = /D[ée]cision\s+n[°o]\s*(\d{4}-\d+)\s+(QPC|DC|LP|L|AUDCV|[A-Z]{1,5})\b/.exec(text);
    if (cc) return { cite: `Cons. const., déc. n° ${cc[1]} ${cc[2]}${when ? `, ${when}` : ""}`, year: yr };
    if (/Conseil d['’]État/i.test(text)) {
      const num = /(?:N°|n°|,)\s*(\d{5,7})\b/.exec(text);
      if (!num) return null;
      const ch = /\b(\d{1,2})\s*(?:ème|ᵉ|e|ère|re)?\s+chambre/i.exec(text);
      const sec = /chambres réunies/i.test(text) ? "ch. réunies" : /Assemblée/i.test(text) ? "Ass." : /Section/.test(text) ? "Sect." : ch ? `${ch[1]}e ch.` : "";
      return { cite: ["CE", sec, when, `n° ${num[1]}`].filter(Boolean).join(", "), year: yr };
    }
    const pv = /(?:pourvoi\s+)?n[°o]\s*(\d{2}-\d{2}\.\d{3})\b/i.exec(text) || /\b(\d{2}-\d{2}\.\d{3})\b/.exec(text);
    if (pv && /Cour de cassation|Cass\./i.test(text)) {
      const ch = /(Première|1[èe]re?)\s+chambre\s+civile/i.test(text) ? "civ. 1re" : /(Deuxième|2[èe]me?|2e)\s+chambre\s+civile/i.test(text) ? "civ. 2e"
        : /(Troisième|3[èe]me?|3e)\s+chambre\s+civile/i.test(text) ? "civ. 3e" : /chambre commerciale/i.test(text) ? "com."
        : /chambre sociale/i.test(text) ? "soc." : /chambre criminelle/i.test(text) ? "crim." : "";
      return { cite: [`Cass.${ch ? " " + ch : ""}`, when, `n° ${pv[1]}`].filter(Boolean).join(", "), year: yr };
    }
    return null;
  }

  // Italy: "Corte cost., sent. n. 24 del 2019", "Corte cost., ord. n. 119 del 2018", "Cass., sez. un., 6 ottobre 2023, n. 28167".
  // Common practice, UNVERIFIED against an official guide. Corte costituzionale pages carry "Sentenza n. N del YYYY".
  const IT_MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
  function detectItCase(title, head) {
    const text = `${title} ${head}`;
    const cass = /\bSez\.\s*(U|\d+|[IVX]+|[A-Z]{1,3})\b[^]{0,80}?\b(Sentenza|Ordinanza)\s+n\.\s*(\d+)\s+del\s+(\d{2})\/(\d{2})\/((?:19|20)\d{2})\b/.exec(text);
    if (cass) {
      const sez = cass[1] === "U" ? "sez. un." : `sez. ${cass[1]}`;
      return { cite: `Cass., ${sez}, ${+cass[4]} ${IT_MONTHS[+cass[5] - 1]} ${cass[6]}, n. ${cass[3]}`, year: cass[6] };
    }
    const cc = /\b(Sentenza|Ordinanza)\s+n\.?\s*(\d{1,4})\s+del\s+((?:19|20)\d{2})\b/i.exec(text)
      || (/ECLI:IT:COST|Corte costituzionale/i.test(text) && /\b(Sentenza|Ordinanza)\s+(\d{1,4})\/((?:19|20)\d{2})\b/i.exec(text));
    if (!cc) return null;
    // Decision date ("Così deciso in Roma, ... il 5 giugno 1956", or "Data decisione: 05/06/1956"): "Corte cost., sent. 5 giugno 1956, n. 1".
    const kind = /^s/i.test(cc[1]) ? "sent." : "ord.";
    const dm = new RegExp(`Così deciso[^.]{0,160}?\\bil\\s+(\\d{1,2})(?:º|°)?\\s+(${IT_MONTHS.join("|")})\\s+(${cc[3]})\\b`, "i").exec(text)
      || new RegExp(`Data (?:della )?decisione:?\\s*(\\d{1,2})[/.](\\d{1,2})[/.](${cc[3]})\\b`, "i").exec(text);
    if (dm) {
      const mo = /^\d+$/.test(dm[2]) ? IT_MONTHS[+dm[2] - 1] : dm[2].toLowerCase();
      if (mo) return { cite: `Corte cost., ${kind} ${+dm[1]} ${mo} ${cc[3]}, n. ${cc[2]}`, year: cc[3] };
    }
    return { cite: `Corte cost., ${kind} n. ${cc[2]} del ${cc[3]}`, year: cc[3] };
  }

  // Spain: "STC 58/2018, de 4 de junio", "ATC 56/2023, de 20 de febrero", "STS 496/2022, de ..." (the number carries the year).
  // Needs the court (Tribunal Constitucional / Supremo, or the STC/ATC/STS/ATS abbreviation). UNVERIFIED against TC guidance.
  const ES_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  function detectEsCase(title, head) {
    const text = `${title} ${head}`;
    let court = /\b(?:STC|ATC)\b|Tribunal Constitucional|ECLI:ES:TC/.test(text) ? "TC" : /\b(?:STS|ATS)\b|Tribunal Supremo|ECLI:ES:TS/.test(text) ? "TS" : "";
    const num = /\b(?:STC|ATC|STS|ATS|Sentencia|SENTENCIA|Auto|AUTO)\s+(?:n[úu]m\.\s*)?(\d{1,4}\/(?:19|20)\d{2})\b/.exec(text);
    if (!court || !num) return null;
    const auto = /\b(?:ATC|ATS|Auto|AUTO)\b/.test(text.slice(Math.max(0, num.index - 2), num.index + 12)) || /ECLI:ES:T[CS]:\d{4}:\d+A\b/.test(text);
    const dm = new RegExp(`\\b${num[1].replace("/", "\\/")},\\s*de\\s+(\\d{1,2})\\s+de\\s+(${ES_MONTHS.join("|")})`, "i").exec(text);
    const when = dm ? `, de ${+dm[1]} de ${dm[2].toLowerCase()}` : "";
    return { cite: `${auto ? "A" : "S"}${court} ${num[1]}${when}`, year: num[1].slice(-4) };
  }

  // EU courts: "Judgment of 13 May 2014, Google Spain and Google, C-131/12, EU:C:2014:317" (name omitted when unknown;
  // "Case C-131/12, EU:C:2014:317" when the date is unknown). UNVERIFIED against the Court's own citation guidance.
  function detectEuCase(title, head) {
    const text = `${title} ${head}`;
    // A hyphen is required ("C-131/12"): a bare "C 5/10" is not a case number.
    const num = /(?<![A-Za-z])([CTF])[-‑–](\d{1,4})\/(\d{2})\b/.exec(text);
    const ecli = /\bECLI:(EU:[CTF]:\d{4}:\d+)\b/.exec(text);
    if (!num || !(ecli || /Court of Justice|CJEU|CURIA|General Court|(?<![A-Za-z])Gerichtshof|Cour de justice|Tribunal de Justicia/i.test(text))) return null;
    let date = null;
    // Prefer the date right after "Judgment of" / "Order of" / "delivered", else the first date on the page.
    const dateRe = [/\b(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})\b/, new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS.join("|")})\\s+((?:19|20)\\d{2})\\b`)];
    const pick = (s) => {
      const n = dateRe[0].exec(s), mi = dateRe[1].exec(s);
      if (n && (!mi || n.index < mi.index)) return { d: +n[1], m: +n[2], y: n[3] };
      return mi ? { d: +mi[1], m: MONTHS.indexOf(mi[2]) + 1, y: mi[3] } : null;
    };
    const anchor = /(?:Judgment|Order|Opinion|Arr[êe]t|Urteil|delivered|Sentencia)[^\n]{0,60}/i.exec(text);
    date = (anchor && pick(anchor[0])) || pick(text);
    const no = `${num[1]}-${num[2]}/${num[3]}`;
    const tail = ecli ? `, ${ecli[1]}` : "";
    const top = text.slice(0, 500);
    const kind = /Opinion of Advocate General/i.test(top) ? "Opinion of Advocate General" : /\bOrder of the (?:Court|Vice-President|President)|\bOrder of\b/i.test(top) ? "Order" : "Judgment";
    return { cite: date ? `${kind} of ${date.d} ${MONTHS[date.m - 1]} ${date.y}, ${no}${tail}` : `Case ${no}${tail}`, year: date ? String(date.y) : "" };
  }

  // Brazil: "STF, ADI 0.000 MC, Rel. Min. [Name], DJe 12.06.2018" (illustrative placeholders, not a real case; court, class + number, rapporteur, DJe or judgment date).
  // Court from its name or from the class (REsp = STJ; ADI/ADPF/ADC/RE = STF). Common practice, UNVERIFIED (ABNT NBR 6023 not read).
  const PT_MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const ptDate = (text) => {
    const dm = new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${PT_MONTHS.join("|")}|marco)\\s+de\\s+((?:19|20)\\d{2})\\b`, "i").exec(text);
    if (dm) return { d: +dm[1], m: PT_MONTHS.indexOf(dm[2].toLowerCase().replace("marco", "março")) + 1, y: +dm[3] };
    const n = /\b(\d{1,2})[./](\d{1,2})[./]((?:19|20)\d{2})\b/.exec(text);
    return n ? { d: +n[1], m: +n[2], y: +n[3] } : null;
  };
  function detectBrCase(title, head) {
    const text = `${title} ${head}`;
    const num = "(\\d{1,3}(?:\\.\\d{3})+|\\d{1,7})";
    const stf = new RegExp(`\\b(ADI|ADPF|ADC|ADO|ARE|RE|RCL|Rcl|HC|MS|AI)\\s*(?:n[º°.]?\\s*)?${num}(?:[-\\s]?(MC|AgR|ED|QO|RG))?(?!\\d)`).exec(text);
    const stj = new RegExp(`\\b(REsp|AREsp|AgInt|EDcl|AgRg|RMS|RHC|HC)\\s*(?:n[º°.]?\\s*)?${num}(?:\\/([A-Z]{2}))?(?!\\d)`).exec(text);
    let court = /Supremo Tribunal Federal|\bSTF\b/.test(text) ? "STF" : /Superior Tribunal de Justiça|\bSTJ\b/.test(text) ? "STJ" : /Tribunal Superior do Trabalho|\bTST\b/.test(text) ? "TST" : "";
    let hit = null;
    // A court named on the page wins; a case class only decides when no court is named (an STF page may mention a REsp and vice versa).
    const named = court;
    if (stj && (named === "STJ" || (!named && /^(REsp|AREsp)$/.test(stj[1])))) { court = "STJ"; hit = stj; }
    else if (stf && (named === "STF" || (!named && /^(ADI|ADPF|ADC|ADO|RCL|Rcl)$/.test(stf[1])))) { court = "STF"; hit = stf; }
    else if (court && (stf || stj)) hit = stf || stj;
    if (!court || !hit) return null;
    const cls = hit[1] === "RCL" ? "Rcl" : hit[1];
    const id = `${cls} ${hit[2]}${hit[3] && hit[3].length <= 4 && /^[A-Z]/.test(hit[3]) && court === "STF" ? " " + hit[3] : ""}${court === "STJ" && hit[3] ? "/" + hit[3] : ""}`;
    // "Rel. Min. X", "Relator: Min. X", "Relator(a): Min. X"; the name is at most 3 words and stops before page labels like "Tribunal Pleno".
    const rel = /(?<![\p{L}])Rel(?:ator(?:\(a\)|a)?|\.)?:?\s*(?:Min(?:istr[oa])?\.?\s*)([\p{Lu}][\p{L}]+(?:\s+(?:(?:de|da|do|dos|das)\s+)?(?!Tribunal|Plen|Julg|[ÓO]rg|Publica|Data|Parte|Ement|Decis|Ac[óo]rd|Relat|Recorr|Agrav)[\p{Lu}][\p{L}]+){0,2})/u.exec(text);
    const pub = /Publica[çc][ãa]o:\s*[^,\n]{0,20},?\s*(\d{1,2}\s+de\s+\p{L}+\s+de\s+\d{4})/iu.exec(text);
    const date = ptDate(pub ? pub[1] : text);
    const p2 = (n) => String(n).padStart(2, "0");
    const when = !date ? "" : pub ? `DJe ${p2(date.d)}.${p2(date.m)}.${date.y}` : `j. ${p2(date.d)}.${p2(date.m)}.${date.y}`;
    return { cite: [court, id, rel ? `Rel. Min. ${rel[1].trim()}` : "", when].filter(Boolean).join(", "), year: date ? String(date.y) : "" };
  }

  // Portugal: "Ac. do STJ de 15 de março de 2018, proc. n.º 123/16.0T8LSB.L1.S1"; Tribunal Constitucional "Ac. do TC n.º 123/2018".
  // Common practice, UNVERIFIED. Process numbers (dgsi.pt style) are required for the ordinary courts.
  function detectPtCase(title, head) {
    const text = `${title} ${head}`;
    const proc = /\b(\d{1,5}\/\d{2}\.\d[A-Z0-9]{3,7}(?:\.[A-Z]\d{1,2}){0,3})\b/.exec(text);
    const tcN = /Ac[óo]rd[ãa]o\s+n\.?[º°o]?\s*(\d{1,4}\/(?:19|20)\d{2})/i.exec(text);
    const rels = { Lisboa: "TRL", Porto: "TRP", Coimbra: "TRC", Évora: "TRE", Guimarães: "TRG" };
    const rel = /Tribunal da Rela[çc][ãa]o de (Lisboa|Porto|Coimbra|Évora|Guimarães)/.exec(text);
    const court = /Tribunal Constitucional/i.test(text) && tcN ? "TC" : rel ? rels[rel[1]] : /Supremo Tribunal Administrativo|\bSTA\b/.test(text) ? "STA"
      : /Supremo Tribunal de Justiça|\bSTJ\b/.test(text) ? "STJ" : "";
    if (!court || (court === "TC" ? !tcN : !proc)) return null;
    let date = ptDate(text);
    if (court === "TC") {
      // The page quotes lower-court dates; the acórdão's own date falls in the year of its number.
      const re = new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${PT_MONTHS.join("|")})\\s+de\\s+${tcN[1].slice(-4)}\\b`, "gi");
      let last = null, mm;
      while ((mm = re.exec(text))) last = mm;
      date = last ? { d: +last[1], m: PT_MONTHS.indexOf(last[2].toLowerCase()) + 1, y: +tcN[1].slice(-4) } : null;
    }
    const when = date ? ` de ${date.d} de ${PT_MONTHS[date.m - 1]} de ${date.y}` : "";
    const cite = court === "TC" ? `Ac. do TC n.º ${tcN[1]}${when}` : `Ac. do ${court}${when}, proc. n.º ${proc[1]}`;
    return { cite, year: date ? String(date.y) : (tcN ? tcN[1].slice(-4) : "") };
  }

  // Japan: "最高裁判所第一小法廷判決昭和31年10月4日集民23号349頁" (court, decision type, era date, reporter; the 事件番号 stands in
  // when no reporter is shown). Era dates stay as the page writes them. Common practice, UNVERIFIED against 法律文献の引用方法.
  function detectJpCase(title, head) {
    const text = `${title} ${head}`.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    const court = /(最高裁判所(?:第[一二三]小法廷|大法廷)?|[^\s　、。]{2,5}高等裁判所|[^\s　、。]{2,5}地方裁判所)/.exec(text);
    const no = /(明治|大正|昭和|平成|令和)(元|\d{1,2})年?\s*[(（](オ|受|ク|ネ|行ツ|行ヒ|あ|い|う|え|お|う|行ケ|行コ|ワ|ネ|ヨ|[ぁ-ん]{1,2})[)）]\s*第?(\d+)号?/.exec(text);
    const rep = /(集民|民集|刑集|集刑|判時|判タ)\s*(?:第?(\d+)巻)?\s*第?(\d+)号\s*(\d+)頁/.exec(text);
    if (!court || !(no || rep)) return null;
    const dateAfter = /裁判年月日\s*[:：]?\s*((?:明治|大正|昭和|平成|令和)(?:元|\d{1,2})年\d{1,2}月\d{1,2}日)/.exec(text)
      || /((?:明治|大正|昭和|平成|令和)(?:元|\d{1,2})年\d{1,2}月\d{1,2}日)/.exec(text);
    const kind = (/(判決|決定|命令)/.exec(text.slice(court.index + court[0].length, court.index + court[0].length + 200)) || [, "判決"])[1];
    const tail = rep ? `${rep[1]}${rep[2] ? rep[2] + "巻" : ""}${rep[3]}号${rep[4]}頁` : `（${no[1]}${no[2] === "元" ? "元" : no[2]}年（${no[3]}）第${no[4]}号）`;
    const eraBase = { 明治: 1867, 大正: 1911, 昭和: 1925, 平成: 1988, 令和: 2018 };
    const dy = dateAfter && /^(明治|大正|昭和|平成|令和)(元|\d{1,2})/.exec(dateAfter[1]);
    const year = dy ? String(eraBase[dy[1]] + (dy[2] === "元" ? 1 : +dy[2])) : "";
    // Supreme Court decisions use the standard short form "最判昭和31年10月4日 集民23号349頁" (大法廷: 最大判, 決定: 最決).
    const sc = /^最高裁判所(第[一二三]小法廷|大法廷)?$/.exec(court[1]);
    if (sc && dateAfter) {
      const short = `最${sc[1] === "大法廷" ? "大" : ""}${kind === "判決" ? "判" : kind === "決定" ? "決" : "命"}`;
      return { cite: `${short}${dateAfter[1]} ${tail}`, year };
    }
    return { cite: `${court[1]}${kind}${dateAfter ? dateAfter[1] : ""}${tail}`, year };
  }

  // South Korea: "대법원 2023. 2. 2. 선고 2018다261773 판결" (en banc: "... 전원합의체 판결"); Constitutional Court
  // "헌재 2024. 8. 29. 2020헌마389 결정". The en-banc marker placement and the Constitutional Court form are UNVERIFIED.
  function detectKrCase(title, head) {
    const text = `${title} ${head}`;
    const dt = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\./.exec(text);
    const date = dt ? `${dt[1]}. ${+dt[2]}. ${+dt[3]}.` : "";
    const hj = /\b(\d{4}헌[가-힣]{1,2}\d{1,6})/.exec(text);
    if (hj && /헌법재판소|헌재/.test(text)) return { cite: `헌재 ${date ? date + " " : ""}${hj[1]} 결정`, year: dt ? dt[1] : "" };
    const no = /\b(\d{4}[가-힣]{1,3}\d{1,6})\b/.exec(text);
    if (!/대법원/.test(text) || !no || !dt) return null;
    const en = /전원합의체/.test(text) ? "전원합의체 " : "";
    const kind = /\b결정\b|결정\s*$/.test(text.replace(/판결/g, "")) && !/판결/.test(text) ? "결정" : "판결";
    return { cite: `대법원 ${date} 선고 ${no[1]} ${en}${kind}`, year: dt[1] };
  }

  // China: "最高人民法院（2019）最高法民终123号民事判决书" (court + 案号 + document type; the number 123 is a placeholder, not a real case); guiding cases take the form "最高人民法院指导案例N号" (N = the case number).
  // Format is common practice, UNVERIFIED (no 案号 was fetched).
  function detectCnCase(title, head) {
    const text = `${title} ${head}`;
    const g = /指导(?:性)?案例\s*(\d{1,3})\s*号/.exec(text);
    const an = /[（(](\d{4})[）)]((?!年|第)[一-龥A-Za-z0-9]{2,20}?\d+号)/.exec(text);
    if (!an && !g) return null;
    // A guiding-case page (number in the title or at the very top) quotes lower-court 案号 in its body: the guiding-case cite wins.
    const gTop = /指导(?:性)?案例\s*(\d{1,3})\s*号/.exec(title) || /指导(?:性)?案例\s*(\d{1,3})\s*号/.exec(String(head).slice(0, 200));
    if (gTop) return { cite: `最高人民法院指导案例${gTop[1]}号`, year: "" };
    if (an) {
      // Court = the last court name before the 案号 (the issuing court), falling back to the first one anywhere.
      const courtRe = /(最高人民法院|[一-龥]{2,6}省高级人民法院|[一-龥]{2,6}(?:高级|中级|基层)人民法院|[一-龥]{2,4}知识产权法院)/g;
      let court = null, cm;
      const before = text.slice(0, an.index);
      while ((cm = courtRe.exec(before))) court = cm;
      if (!court) { courtRe.lastIndex = 0; court = courtRe.exec(text); }
      if (!court) return null;
      const dt = /(民事|刑事|行政|执行)(判决书|裁定书|调解书|决定书)/.exec(text);
      return { cite: `${court[1]}（${an[1]}）${an[2]}${dt ? dt[1] + dt[2] : ""}`, year: an[1] };
    }
    return { cite: `最高人民法院指导案例${g[1]}号`, year: "" };
  }

  // Russia: "Постановление Конституционного Суда РФ от 2 июля 2024 г. № 34-П" (common form, UNVERIFIED against an official guide;
  // verified only that mirror pages show "от <date> N 34-П"). Needs a "-П" number or a court word plus a decision number.
  const RU_MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  function detectRuCase(title, head) {
    const text = `${title} ${head}`;
    const num = /(?:№|\bN)\s*(\d{1,3}-(?:П|О|ЭС\d{2}-\d+)|[АA]\d{2}-\d+\/\d{4}|\d{1,3}-[А-ЯЁ]{1,3}\d{0,2}-\d+)/.exec(text);
    if (!num) return null;
    // \w and \b are ASCII-only in JS, so Cyrillic needs explicit letter classes and the u flag.
    const kind = /(?<![\p{L}])(Постановление|Определение|Решение|Обзор)(?![\p{L}])/iu.exec(text);
    let court = "";
    if (/Конституционн\p{L}+\s+Суд\p{L}*|(?<![\p{L}])КС\s*РФ(?![\p{L}])/u.test(text)) court = "Конституционного Суда РФ";
    else if (/Верховн\p{L}+\s+Суд\p{L}*|(?<![\p{L}])ВС\s*РФ(?![\p{L}])/u.test(text)) court = "Верховного Суда РФ";
    else if (/Арбитражн\p{L}+\s+суд\p{L}*/iu.test(text)) court = "Арбитражного суда";
    else if (/Европейск\p{L}+\s+Суд\p{L}*/u.test(text)) court = "Европейского Суда по правам человека";
    if (!court) return null;
    const k = kind ? kind[1][0].toUpperCase() + kind[1].slice(1).toLowerCase() : "Постановление";
    const dl = /от\s+(\d{1,2})\s+([а-яё]+)\s+(\d{4})\s*г/i.exec(text);
    const ds = /от\s+(\d{2})\.(\d{2})\.(\d{4})/.exec(text);
    let date = "", year = "";
    if (dl && RU_MONTHS.includes(dl[2].toLowerCase())) { date = `от ${+dl[1]} ${dl[2].toLowerCase()} ${dl[3]} г.`; year = dl[3]; }
    else if (ds && +ds[2] >= 1 && +ds[2] <= 12) { date = `от ${+ds[1]} ${RU_MONTHS[+ds[2] - 1]} ${ds[3]} г.`; year = ds[3]; }
    return { cite: `${k} ${court}${date ? " " + date : ""} № ${num[1]}`, year };
  }

  // Arabic jurisdictions (UAE-style appeal numbers): "الطعن رقم 1167 لسنة 2024 تجاري". No official citation form was found,
  // so this only reproduces the number as the page states it, with the court if named. UNVERIFIED.
  function detectArCase(title, head) {
    const text = `${title} ${head}`.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6F0));
    const m = /(الطعن|الطعون|القضية|الدعوى)\s*(?:رقم|رقـم)?\s*(\d{1,6})\s*(?:\/\s*\d+\s*)?(?:لسنة|لعام|سنة)\s*(\d{4})\s*(تجاري|مدني|إداري|جزائي|جنائي|عمالي|شرعي)?/.exec(text);
    if (!m) return null;
    const court = /(المحكمة الاتحادية العليا|محكمة التمييز|محكمة النقض|المحكمة العليا|محكمة التعقيب|المحكمة الدستورية العليا|المحكمة الدستورية)/.exec(text);
    return { cite: `${court ? court[1] + "، " : ""}${m[1]} رقم ${m[2]} لسنة ${m[3]}${m[4] ? " " + m[4] : ""}`, year: m[3] };
  }

  // Mexico: "Tesis 2a./J. 1/2021 (10a.), Segunda Sala, Décima Época, registro digital 2022825". The SCJN guide was not reachable;
  // field order follows the SJF localizer. UNVERIFIED.
  function detectMxCase(title, head) {
    const text = `${title} ${head}`.normalize("NFC");
    const reg = /(?:Registro digital|N[úu]mero de registro)\s*:?\s*(\d{6,7})/i.exec(text);
    // Jurisprudence ("2a./J. 1/2021", "P./J. 5/2020"), isolated theses of the Salas/Pleno ("1a. CXXX/2019", "P. II/2020") and of tribunales colegiados ("XXVII.1o.2 K").
    const tesis = /(?<![\p{L}\d])((?:\d+a\.\/J\.\s*\d+\/\d{4}|P\.\/J\.\s*\d+\/\d{4}|(?:P|\d+a)\.\s*[IVXLC]+\/\d{4}|[IVXL]+\.\d+o?\.(?:[A-Z]\.)?\d+\s*[A-Z]?)\s*\(\d+a\.\))/u.exec(text);
    if (!tesis) return null;
    const organ = /(Pleno de la Suprema Corte de Justicia de la Naci[óo]n|(?:Primera|Segunda) Sala|Pleno Regional[^,.;\n]{0,60}|(?:Primer|Segundo|Tercer|Cuarto|Quinto|Sexto|S[ée]ptimo|Octavo|Noveno|D[ée]cimo)[a-zéó ]{0,30}Tribunal Colegiado[^,.;\n]{0,70})/i.exec(text);
    const epoca = /((?:D[ée]cima|Und[ée]cima|Duod[ée]cima|Novena|Octava|S[ée]ptima)\s+[ÉE]poca)/i.exec(text);
    const tipo = !tesis ? "" : /\/J\./.test(tesis[1]) ? "jurisprudencia" : "tesis aislada";
    const parts = [tesis ? `Tesis ${tesis[1]}` : "", organ ? organ[1].trim() : "", epoca ? epoca[1] : "", tipo, reg ? `registro digital ${reg[1]}` : ""].filter(Boolean);
    return { cite: parts.join(", "), year: tesis ? (/\/(\d{4})/.exec(tesis[1]) || [])[1] || "" : "" };
  }

  // Colombia: "Corte Constitucional, sentencia T-086 de 2020" (expected form, UNVERIFIED). Accepts "T-086/20" and "T-086 de 2020".
  function detectCoCase(title, head) {
    const text = `${title} ${head}`;
    const m = /\b(SU|SV|T|C|A)-\s?(\d{1,4})\s*(?:\/|\s+de\s+)(\d{4}|\d{2})\b/.exec(text);
    if (!m) return null;
    // The court must be named in the title or near the top (a number like "C-131/12" elsewhere is not enough).
    const top = `${title} ${String(head).slice(0, 600)}`;
    const courtWord = /Corte Constitucional|corteconstitucional\.gov\.co/i.test(top) ? "Corte Constitucional"
      : /Corte Suprema de Justicia/i.test(top) ? "Corte Suprema de Justicia" : /Consejo de Estado/i.test(top) ? "Consejo de Estado" : "";
    if (!courtWord) return null;
    const y = m[3].length === 2 ? (+m[3] > 90 ? "19" : "20") + m[3] : m[3];
    const kind = m[1] === "A" ? "auto" : "sentencia";
    return { cite: `${courtWord}, ${kind} ${m[1]}-${m[2].padStart(3, "0")} de ${y}`, year: y };
  }

  // Argentina: CSJN, «Mendoza, Beatriz c/ Estado Nacional s/ daños», 8/7/2008, Fallos: 331:1622 (common practice; the Fallos
  // volume:page cite is the official collection, a "CSJ 000551/2021/RH001" docket is the fallback). Needs the court name plus a cite.
  function detectArgCase(title, head) {
    const text = `${title} ${head}`;
    // The court must be named in the title or near the top, not merely mentioned deeper in the text.
    if (!/Corte Suprema de Justicia de la Naci[óo]n|\bCSJN\b|\bCSJ\s+\d/.test(`${title} ${String(head).slice(0, 600)}`)) return null;
    const fl = /\bFallos:?\s*(\d{3})\s*[:,]\s*(\d{1,4})\b/i.exec(text);
    const dk = /\bCSJ\s+(\d{1,7}\/\d{4}(?:\/[A-Z]{1,3}\d{1,3})*)/.exec(text);
    if (!fl && !dk) return null;
    let y = "", date = "";
    // Prefer the date after "Buenos Aires," (where the Court signs) or just before "Fallos", else the first date.
    const bsas = /Buenos Aires,?\s*[^\n]{0,40}/i.exec(text);
    const fpos = /\bFallos\b/i.exec(text);
    const near = (bsas && bsas[0]) || (fpos ? text.slice(Math.max(0, fpos.index - 60), fpos.index + 60) : "");
    const dlRe = new RegExp(`(?<![\\p{L}\\d])(\\d{1,2})\\s+de\\s+(${ES_MONTHS.join("|")})\\s+de\\s+(\\d{4})`, "iu");
    const dnRe = /(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/;
    const dl = dlRe.exec(near) || dlRe.exec(text);
    const dn = dnRe.exec(near) || dnRe.exec(text);
    if (dl) { date = `${+dl[1]}/${ES_MONTHS.indexOf(dl[2].toLowerCase()) + 1}/${dl[3]}`; y = dl[3]; }
    else if (dn && +dn[2] >= 1 && +dn[2] <= 12 && +dn[1] >= 1 && +dn[1] <= 31) { date = `${+dn[1]}/${+dn[2]}/${dn[3]}`; y = dn[3]; }
    // The caption: "X c/ Y s/ Z" in the title, else the first line of the page head that has that shape.
    const cap = (s) => /(?<![\p{L}])(?:c|s)\/\s*\S/u.test(s);
    const clean = (s) => s.replace(/\s*[|–—]\s*(?:Corte Suprema|CSJN|Fallos|SAIJ|Jurisprudencia).*$/i, "").replace(/\s+-\s+(?:Corte Suprema|CSJN|Fallos|SAIJ)\b.*$/i, "").replace(/[.\s]+$/, "").trim();
    let name = cap(title) ? clean(title) : "";
    if (!name) {
      const line = String(head).split(/\n/).map((l) => l.trim()).find((l) => l.length < 220 && /\sc\/\s|\ss\/\s/.test(l));
      if (line) name = clean(line);
    }
    const ref = fl ? `Fallos: ${fl[1]}:${fl[2]}` : `CSJ ${dk[1]}`;
    return { cite: ["CSJN", name ? `«${name}»` : "", date, ref].filter(Boolean).join(", "), year: y };
  }

  // Citation style -> the detector for that jurisdiction. Styles not listed have no court form.
  const DETECTORS = {
    bluebook: detectCase,
    oscola: detectUkCase,
    mcgill: detectCaCase,
    aglc: detectAuCase,
    india: detectInCase,
    de: detectDeCase,
    at: detectAtCase,
    ch: detectChCase,
    fr: detectFrCase,
    it: detectItCase,
    es: detectEsCase,
    eu: detectEuCase,
    br: detectBrCase,
    pt: detectPtCase,
    jp: detectJpCase,
    kr: detectKrCase,
    cn: detectCnCase,
    ru: detectRuCase,
    ar: detectArCase,
    ag: detectArgCase,
    mx: detectMxCase,
    co: detectCoCase,
  };

  // The decision's citation parts for a style, or null when the page isn't such a decision.
  function detectCourtCase(style, title, head) {
    const detect = Object.hasOwn(DETECTORS, style) ? DETECTORS[style] : null;
    return detect ? detect(title, head) : null;
  }

  globalThis.__huemarkCourts = { MONTHS, FR_MONTHS, IT_MONTHS, ES_MONTHS, PT_MONTHS, RU_MONTHS, detectCourtCase };
})();
