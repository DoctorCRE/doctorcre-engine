# Source registry

The migration, [Wave 2 seed](../../schema/seed-territory-radar-wave2.sql) and [registry repair](../../schema/fix-territory-radar-registry-and-practice-signals.sql) fill `territory_radar_source` with these rows. Every Wave 1 row was observed live and open on 2026-12-07 (the Mac Studio source audit): no login, key, CAPTCHA or paywall. All are public agencies, public feeds or public publications. Adapter parameters beyond the URL (CivicClerk category IDs, ArcGIS `where` clauses, link patterns) are set by the builder from one recorded response per adapter and kept in the seed.

Tier: 1 agendas and review committees · 2 regulatory and health filings · 3 land records · 4 local news and EDCs · 5 firms and health systems. Confidence is the source's default before TR-11.

## Enabled in Wave 1 (54)

### CivicClerk, one adapter (11)

| id                         | Corridors     | Jurisdiction            | Bodies read                                                                  | Tier |
| -------------------------- | ------------- | ----------------------- | ---------------------------------------------------------------------------- | ---- |
| `civicclerk-pensacolafl`   | pensacola     | City of Pensacola       | Planning Board, ARB, CRA, ZBA, Gateway Review, redevelopment boards, Council | 1    |
| `civicclerk-escambiacofl`  | pensacola     | Escambia County         | Development Review Committee, Planning Board, Board of Adjustment, BCC, CRA  | 1    |
| `civicclerk-santarosacofl` | santa-rosa    | Santa Rosa County       | Zoning Board, Commission incl. Special Rezoning                              | 1    |
| `civicclerk-miltonfl`      | santa-rosa    | City of Milton          | Planning Board, BOA, CRA, Historic Preservation, utility board               | 1    |
| `civicclerk-crestviewfl`   | okaloosa      | City of Crestview       | Planning and Development Board, LPA, CRA                                     | 1    |
| `civicclerk-destinfl`      | okaloosa      | City of Destin          | Technical Review Committee, LPA, Harbor CRA, BOA                             | 1    |
| `civicclerk-daphneal`      | eastern-shore | City of Daphne          | Planning Commission, Site Preview, BZA, Council                              | 1    |
| `civicclerk-fairhopeal`    | eastern-shore | City of Fairhope        | Planning Commission, BOA, Council                                            | 1    |
| `civicclerk-orangebeachal` | south-baldwin | City of Orange Beach    | Council, Committee of the Whole, work sessions                               | 1    |
| `civicclerk-mobileal`      | mobile        | City of Mobile          | City Council                                                                 | 1    |
| `civicclerk-tallahasseefl` | tallahassee   | Tallahassee-Leon County | Planning Commission, LPA, CRA boards                                         | 1    |

All use `https://<tenant>.api.civicclerk.com/v1/Events`. Published files may supply only a file ID. The tenant also serves the agenda when the packet is too large. Confidence `official`.

### State filings (3)

| id                          | Adapter     | Corridors                                                       | Name                                               | URL                                                                              | Tier |
| --------------------------- | ----------- | --------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------- | ---- |
| `nwfwmd-notices-of-receipt` | nwfwmd-json | pensacola, santa-rosa, okaloosa, south-walton, bay, tallahassee | NWFWMD Notices of Receipt                          | `https://permitting.sjrwmd.com/restapi-nw/api/custom/search/NWRcptNoticesList/`  | 2    |
| `fdep-erp-nwd`              | arcgis-rest | pensacola, santa-rosa, okaloosa, south-walton, bay, tallahassee | FDEP Environmental Resource Permits, NW District   | `https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1`       | 2    |
| `shpda-con-announcements`   | shpda-http  | eastern-shore, south-baldwin, mobile, dothan                    | Alabama SHPDA CON announcements and CONRB meetings | `http://shpda.alabama.gov/Announcements/certificateofneed/conannouncements.aspx` | 2    |

Confidence `official`. SHPDA links to the CONRB agenda index at `conrbmeetings.aspx`. Both indexes can link documents with relative paths.

### Land records (1)

| id                     | Adapter     | Corridors                                                       | Name                                                                                             | URL                                                                                                              | Tier |
| ---------------------- | ----------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ---- |
| `floridagio-cadastral` | arcgis-rest | pensacola, santa-rosa, okaloosa, south-walton, bay, tallahassee | Florida Statewide Cadastral (200 per page by county and sale year, 1,000 matching sales per run) | `https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0` | 3    |

Confidence `official`. The live use codes are `010` and `050` through `069`. Older registry entries have an extra leading zero. Owner names are not stored.

### Direct RSS (11)

| id                       | Corridors                                          | Publication           | URL                                                             | Tier | Confidence |
| ------------------------ | -------------------------------------------------- | --------------------- | --------------------------------------------------------------- | ---- | ---------- |
| `rss-ricksblog`          | pensacola, santa-rosa                              | Rick's Blog           | `https://ricksblog.biz/feed/`                                   | 4    | reported   |
| `rss-inweekly`           | pensacola                                          | Inweekly              | `https://inweekly.net/feed/`                                    | 4    | reported   |
| `rss-getthecoast`        | santa-rosa, okaloosa, south-walton                 | Get The Coast         | `https://getthecoast.com/feed/`                                 | 4    | reported   |
| `rss-northescambia`      | pensacola                                          | NorthEscambia.com     | `https://www.northescambia.com/feed`                            | 4    | reported   |
| `rss-850business`        | pensacola, santa-rosa, okaloosa, south-walton, bay | 850 Business Magazine | `https://www.850businessmagazine.com/feed/`                     | 4    | reported   |
| `rss-wkrg`               | mobile, eastern-shore, south-baldwin               | WKRG                  | `https://www.wkrg.com/feed/`                                    | 4    | reported   |
| `rss-fox10`              | mobile, eastern-shore, south-baldwin               | FOX10                 | `https://www.fox10tv.com/arc/outboundfeeds/rss/?outputType=xml` | 4    | reported   |
| `rss-alcom-business`     | mobile, eastern-shore, south-baldwin               | AL.com business       | `https://www.al.com/arc/outboundfeeds/rss/category/business/`   | 4    | reported   |
| `rss-tallahasseereports` | tallahassee                                        | Tallahassee Reports   | `https://www.tallahasseereports.com/feed/`                      | 4    | reported   |
| `rss-mobilechamber`      | mobile                                             | Mobile Chamber        | `https://www.mobilechamber.com/feed/`                           | 4    | reported   |
| `rss-naipensacola`       | pensacola, santa-rosa, okaloosa                    | NAI Pensacola         | `https://naipensacola.com/feed/`                                | 5    | reported   |

### Google News `site:` RSS (12)

`https://news.google.com/rss/search?q=site:<domain>+when:30d&hl=en-US&gl=US&ceid=US:en`, `strip_publisher: true`, tier 4, confidence `reported`. Headlines and links only; the paywalled article is never fetched.

| id                      | Corridors                                                       | Domain                    |
| ----------------------- | --------------------------------------------------------------- | ------------------------- |
| `gnews-pnj`             | pensacola, santa-rosa                                           | `pnj.com`                 |
| `gnews-nwfdailynews`    | okaloosa, south-walton                                          | `nwfdailynews.com`        |
| `gnews-newsherald`      | bay                                                             | `newsherald.com`          |
| `gnews-destinlog`       | okaloosa, south-walton                                          | `thedestinlog.com`        |
| `gnews-tallahassee`     | tallahassee                                                     | `tallahassee.com`         |
| `gnews-dothaneagle`     | dothan                                                          | `dothaneagle.com`         |
| `gnews-midbaynews`      | okaloosa                                                        | `midbaynews.com`          |
| `gnews-businessalabama` | mobile, eastern-shore, south-baldwin, dothan                    | `businessalabama.com`     |
| `gnews-lagniappe`       | mobile, eastern-shore                                           | `lagniappemobile.com`     |
| `gnews-gulfcoastmedia`  | eastern-shore, south-baldwin                                    | `gulfcoastmedia.com`      |
| `gnews-floridatrend`    | pensacola, santa-rosa, okaloosa, south-walton, bay, tallahassee | `floridatrend.com`        |
| `gnews-850business`     | pensacola, santa-rosa, okaloosa, south-walton, bay              | `850businessmagazine.com` |

### HTML agenda, EDC and firm indexes (16)

| id                        | Corridors                                                       | Name                                                             | URL                                                                       | Tier | Confidence |
| ------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------- | ---- | ---------- |
| `html-okaloosa-iqm2`      | okaloosa                                                        | Okaloosa County board calendar                                   | `https://okaloosacountyfl.iqm2.com/Citizens/Calendar.aspx`                | 1    | official   |
| `html-fwb-iqm2`           | okaloosa                                                        | City of Fort Walton Beach meetings                               | `https://fortwaltonbeachcityfl.iqm2.com/Citizens/Calendar.aspx`           | 1    | official   |
| `html-niceville-agendas`  | okaloosa                                                        | City of Niceville Agenda Center (incl. TRC, Planning Commission) | `https://www.cityofniceville.org/agendacenter`                            | 1    | official   |
| `html-okaloosa-growth`    | okaloosa                                                        | Okaloosa Growth Management news and development orders           | `https://myokaloosa.gov/gm/news`                                          | 1    | official   |
| `html-walton-civicweb`    | south-walton                                                    | Walton County meetings (Design Review Board, planning workshops) | `https://walton.civicweb.net/Portal/MeetingTypeList.aspx`                 | 1    | official   |
| `html-gulfshores-agendas` | south-baldwin                                                   | City of Gulf Shores Agenda Center                                | `https://www.gulfshoresal.gov/AgendaCenter`                               | 1    | official   |
| `html-foley-agendas`      | south-baldwin                                                   | City of Foley boards and council agendas                         | `https://cityoffoley.org/city-boards/agenda-and-minutes/`                 | 1    | official   |
| `html-baldwin-planning`   | eastern-shore, south-baldwin                                    | Baldwin County Planning Commission and BOA agendas               | `https://www.baldwincountyal.gov/services/planning-zoning/meeting-agenda` | 1    | official   |
| `html-dothan-agendas`     | dothan                                                          | City of Dothan Agenda Center                                     | `https://dothan.org/AgendaCenter`                                         | 1    | official   |
| `html-fdot-d3`            | pensacola, santa-rosa, okaloosa, south-walton, bay, tallahassee | FDOT District 3 project notices                                  | `https://www.fdot.gov/contracts/district-offices/d3/lettings`             | 2    | official   |
| `html-floridawest`        | pensacola                                                       | FloridaWest EDC                                                  | `https://www.floridawesteda.com/news-media-center/`                       | 4    | reported   |
| `html-santarosa-edo`      | santa-rosa                                                      | Santa Rosa EDO                                                   | `https://www.santarosaedo.com/`                                           | 4    | reported   |
| `html-oneokaloosa`        | okaloosa                                                        | One Okaloosa EDC                                                 | `https://www.oneokaloosa.org/news`                                        | 4    | reported   |
| `html-bay-edc`            | bay                                                             | Bay EDC                                                          | `https://bayeda.com/news/`                                                | 4    | reported   |
| `html-baldwin-eda`        | eastern-shore, south-baldwin                                    | Baldwin EDA                                                      | `https://baldwinalliance.com/news/`                                       | 4    | reported   |
| `html-stirling-news`      | pensacola                                                       | Stirling Properties news                                         | `https://www.stirlingprop.com/news`                                       | 5    | reported   |

Count: 11 + 3 + 1 + 11 + 12 + 16 = **54**.

## Enabled in Wave 2 (7)

Observed live and open on 2026-12-09 with the same rules. Google News rows use the `site:` feed above with `strip_publisher: true`.

| id                             | Adapter    | Corridors                                          | Name                                                                                                          | Tier | Confidence |
| ------------------------------ | ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---- | ---------- |
| `rss-ballinger`                | rss        | pensacola, santa-rosa                              | Ballinger Publishing (`https://www.ballingerpublishing.com/feed/`)                                            | 4    | reported   |
| `html-pensacola-dib`           | html-index | pensacola                                          | Pensacola Downtown Improvement Board news (`https://downtownpensacola.com/news`, story links, not pagination) | 4    | reported   |
| `html-triumph-gulf-coast`      | html-index | pensacola, santa-rosa, okaloosa, south-walton, bay | Triumph Gulf Coast grant proposals (`https://www.myfloridatriumph.com/proposals/current-proposals/`)          | 2    | official   |
| `gnews-baptist-health`         | rss        | pensacola, santa-rosa                              | Baptist Health Care, `site:ebaptisthealthcare.org`                                                            | 5    | reported   |
| `gnews-infirmary-health`       | rss        | mobile, eastern-shore, south-baldwin               | Infirmary Health, `site:infirmaryhealth.org`                                                                  | 5    | reported   |
| `gnews-usa-health`             | rss        | mobile, eastern-shore                              | USA Health, `site:usahealthsystem.com`                                                                        | 5    | reported   |
| `gnews-ascension-sacred-heart` | rss        | pensacola, santa-rosa, okaloosa, south-walton, bay | Ascension Sacred Heart, `site:ascension.org Pensacola`                                                        | 5    | reported   |

Enabled in total: 54 + 7 = **61**.

## Gated or unverified, seeded disabled

The database refuses `enabled = true` on any row with `access = 'gated'` (decision D-4). Each names its open alternative.

| id                                     | What happened on 2026-12-07                                                                                                                | Open alternative                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `gated-gannett-articles`               | `pnj.com`, `nwfdailynews.com`, `newsherald.com`, `thedestinlog.com`, `waltonsun.com`, `tallahassee.com` article pages answer 402 (paywall) | Google News `site:` feeds above                                                                      |
| `gated-waltonsun-news`                 | Google News `site:waltonsun.com` returned 0 items                                                                                          | `rss-getthecoast`, `gnews-destinlog`                                                                 |
| `gated-reddit`                         | `.json` 403, `.rss` 404/429, login redirect                                                                                                | None automated                                                                                       |
| `gated-sunbiz-search`                  | `search.sunbiz.org` 403 to scripts                                                                                                         | Sunbiz quarterly bulk files (not in Wave 1, see questions)                                           |
| `gated-okaloosa-walton-bay-appraisers` | `okaloosapa.com`, `waltonpa.com`, `baypa.net` bot challenge (403)                                                                          | `floridagio-cadastral`                                                                               |
| `gated-pcb-agendas`                    | `pcbfl.gov` including its Agenda Center 403                                                                                                | None found: open gap for Panama City Beach                                                           |
| `gated-leon-county-drc`                | `cms.leoncountyfl.gov`, `leoncountyfl.gov` 403                                                                                             | `civicclerk-tallahasseefl` (joint Planning Commission)                                               |
| `gated-legistar-pensacola`             | Legistar frontends reset TLS; API 500 for every client that day                                                                            | `civicclerk-pensacolafl` (current meetings); Legistar is the 2017–Oct 2023 archive only              |
| `gated-mid-bay-business-feeds`         | `midbaynews.com/feed/`, `businessalabama.com/feed/` 403                                                                                    | `gnews-midbaynews`, `gnews-businessalabama`                                                          |
| `gated-health-system-news`             | Infirmary and USA Health news 403; HCA newsroom 429                                                                                        | `gnews-baptist-health`, `gnews-infirmary-health`, `gnews-usa-health`, `gnews-ascension-sacred-heart` |
| `gated-permit-portals`                 | EnerGov (Okaloosa, Mobile), Citizenserve (Foley, Gulf Shores), MGO (Pensacola), Tallahassee portals: login or search API unproven          | Agendas and state filings above                                                                      |
| `gated-oev-growdothan`                 | `oev.org`, `growdothan.com` 114-byte stub (likely bot gate)                                                                                | `gnews-tallahassee`, `gnews-dothaneagle`                                                             |

Known open gaps with no source yet: Bay County and Panama City agendas, Gulf Breeze, Freeport, Spanish Fort, Walton TRC, ALDOT Southwest Region, Alabama Secretary of State entities, most utility boards. Pace and Navarre are unincorporated Santa Rosa and are covered by `civicclerk-santarosacofl`.
