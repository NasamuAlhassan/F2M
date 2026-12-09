# Agricultural data sources

Desk research, 8 December 2026. Covers research area 6 of `VISION.md`. How the app uses prices
today is in `PRICES.md`; the backtest result is in `PILOT.md`. No dataset was downloaded.

**Use now** means: free, and the licence we saw allows it. "Reference" means read it and cite it,
but do not copy it into the product. A missing licence is not permission.

Some pages could not be read today (HDX and GhaLII refused, the GCX site had a certificate error,
the FAO price tool needs a browser). Those rows rest on the repo's notes or search summaries.

## The short answer on prices

- There **is** something newer than July 2023 with open access: the World Bank's
  [Real Time Food Prices for Ghana](https://microdata.worldbank.org/catalog/8646), monthly to
  November 2026. **It is a model's estimate, not a price list.** It is built from WFP and FAO series
  and fills gaps with machine learning.
- No current, openly licensed, **market-level observed** price feed for Ghana was found.
- So "today's price" should still come from F2M's own deals and from our own weekly collection.

## Commodity prices

| Source | Licence | Access | Updates / latest | Coverage | Reliability | Use now, free? |
|---|---|---|---|---|---|---|
| [WFP food prices on HDX](https://data.humdata.org/dataset/wfp-food-prices-for-ghana) (from MoFA via FAO) | CC BY-IGO | CSV; importer exists | Ends Jul 2023 | About 16 markets, wholesale | Observed; old | **Yes**, history only |
| [World Bank RTFP Ghana](https://microdata.worldbank.org/catalog/8646), version 17 Nov 2026 | "Open data", cite it; licence text not shown on page | Microdata Library download | Monthly page data to Nov 2026 | 44 markets; maize, millet, sorghum, yam, cassava, cowpea, groundnut, tomato, palm oil, oranges | Modelled; see below | **Probably**, labelled as estimate; read terms first |
| [FAO FPMA Tool](https://fpma.fao.org/giews/fpmat4/) | [CC BY 4.0](https://www.fao.org/contact-us/terms/db-terms-of-use) unless a series says otherwise; no promoting a business with it | Web tool; no API verified | Latest Ghana month **not verified** | Unknown from here | Official compilation | Check the Ghana series by hand |
| [MoFA SRID datasets](https://srid.mofa.gov.gh/datasets) "Agricultural Commodity Prices" | None stated | Site; format not stated | Page dated 7 Nov 2025 | "Retail and wholesale, selected markets" | The official origin | Reference; **ask in writing** |
| [AGRA Food Security Monitor](https://agra.org/wp-content/uploads/2026/10/Food-Security-Monitor-Edition-73-September-2026.pdf), ed. 73 | No reuse statement found | Monthly PDF | Sep 2026 data | **National** averages: maize, rice, sorghum | Its own market system for Ghana; method not reviewed | Reference, as a sanity check |
| [GSS StatsBank CPI](https://statsbank.statsghana.gov.gh/pxweb/en/Macroeconomic%20Indicators/Macroeconomic%20Indicators__Prices%20and%20Inflation/cpi.px/) | Table says "Copyright: No"; no terms page found | Table download | Table to Jan 2026 (updated 5 Feb 2026); newer figures appear in releases | 16 regions, **index and inflation, not cedi prices** | Official | Yes, to adjust old prices for inflation |
| [Ghana Commodity Exchange](https://gcx.com.gh/commodity/) | No data terms found | Site and social posts | Weekly posts seen for Oct 2026 | Warehouse prices: maize, soybean, others | Traded, graded lots; not farm gate | Reference only; ask for permission |
| [Esoko](https://esoko.com) | Commercial | Contract, quote | Unknown | Older sources: about 42 markets | Field-collected | No; paid |
| [FEWS NET](https://fews.net/services) | CC BY on HDX listings (secondary) | Data warehouse | Unknown | **Ghana coverage not confirmed** | Official | Open question |

Cheap "Ghana maize price today" websites show no clear method or licence. Do not use them.

**Cautions on the World Bank series**

- The page's "data coverage" is low (maize 27%, tomato 9%) and the page does not define it. Assume
  recent months may be entirely imputed until the file's own columns show otherwise.
- Its fit scores (0.82 to 0.97) measure the model on data it had, not today's market.
- It has no rice, soybean, onion, pepper or plantain, and uses the ten pre-2019 regions.
- Do **not** load it as `market` (weight 0.8) in `price_observations`. It needs its own labelled
  source, kept out of "latest price". [Study description](https://microdata.worldbank.org/catalog/4483/study-description).

## Production statistics

| Source | Licence | Access / updates | Coverage | Use now? |
|---|---|---|---|---|
| [SRID Facts & Figures 2024](https://srid.mofa.gov.gh/sites/default/files/2025-12/AGRICULTURE%20IN%20GHANA%20(Facts%20&%20Figures)%202024_0.pdf) (posted Dec 2025); production estimates (17 Dec 2025) | None stated | PDF and site; annual | National, major crops | Reference with citation |
| [FAOSTAT](https://www.fao.org/faostat/en/#data/QCL) | CC BY 4.0 ([terms](https://www.fao.org/contact-us/terms/db-terms-of-use)) | Download; annual, lagged; latest year not checked | National only | Yes |
| [USDA FAS Grain and Feed Annual 2026](https://apps.fas.usda.gov/newgainapi/api/Report/DownloadReportByFileName?fileName=Grain+and+Feed+Annual_Accra_Ghana_GH2026-0011.pdf) | US government report; confirm | PDF; yearly | Maize, rice; forecasts | Reference |

District-level production, which matching and forecasting would need, was not found openly.

## Markets and places

| Source | Licence | Notes | Use now? |
|---|---|---|---|
| WFP price file | CC BY-IGO | The markets already mapped in `domain/priceFeeds.ts` | Yes |
| World Bank RTFP | as above | 44 georeferenced markets | Probably |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | ODbL: credit, share-alike for derived databases | `amenity=marketplace`; completeness unknown, check each district | Yes |

Market days, who trades there and what unit each uses have no source found: collect them locally.

## Crop calendars

| Source | Licence | Notes | Use now? |
|---|---|---|---|
| [FAO GIEWS country brief](https://www.fao.org/giews/countrybrief/country.jsp?code=GHA), 19 Aug 2025 | FAO web terms (© FAO) | North: cereals sown May to July. South: main maize harvest ends September | Reference |
| [Maize extension handbook, northern Ghana](https://poverty-action.org/sites/default/files/Community%20Extension%20Agent%20Maize%20Handbook.pdf) (undated here) | None seen | Savanna planting late May to July; harvest late October to November | Reference |

No authoritative yam, tomato or onion calendar was found. Confirm all with an extension officer.

## Weather

| Source | Licence | Access / updates | Reliability | Use now, free? |
|---|---|---|---|---|
| [Ghana Meteorological Agency](https://www.meteo.gov.gh/publications/2026-major-rainy-season-forecast-southern-ghana/) | No terms or API found | Forecast PDFs; seasonal and shorter (2026 issues) | The national authority | Quote with credit; ask before automating |
| [Open-Meteo](https://open-meteo.com/en/terms) | Data CC BY 4.0; free API **non-commercial only** | API, under 10,000 calls a day | Global models, not station-checked here | Prototype only; paid once F2M earns |
| [CHIRPS rainfall](https://www.chc.ucsb.edu/data/chirps) | Public domain | Files; 1981 to near present | Satellite and gauge estimate | Yes. **Use v3: v2 stops after Dec 2026** |
| [NASA POWER](https://power.larc.nasa.gov/docs/referencing/) | Citation requested; terms page not seen | API | Coarse grid | Likely; confirm terms |

## Varieties

| Source | Licence | Notes | Use now? |
|---|---|---|---|
| [Catalogue of varieties released in Ghana, 2019](https://nastag.org/docx/resources/2019%20NATIONAL%20CROP%20VARIETY%20CATALOGUE.pdf) | None stated | No 2025 or 2026 edition found | Reference |
| [TASAI Ghana report 2022](https://tasai.org/wp-content/uploads/2026/07/gha_2022_en_country_report_web.pdf) | Not checked | Counts releases to 2021 | Reference |

Farmers' local variety names are in neither. Keep what the farmer says, as free text.

## Grading standards

| Source | What it gives | Access / licence |
|---|---|---|
| [Ghana Standards Authority catalogue 2018](https://gsa.gov.gh/wp-content/uploads/2018/08/2018-Catalogue-of-Ghana-Standards.pdf) | GS 211:2013 maize; GS 96:2017 sorghum; GS 734:2016 pearl millet; GS 150:2016 fresh yams; GS 313:2001 groundnut; a rice standard | © GSA; buy the documents (price not found). Check for newer editions |
| [LI 2428, aflatoxin control in maize, 2020](https://ghalii.org/akn/gh/act/li/2020/2428/eng@2020-10-09/source.pdf) | Moisture limit 13% and a grading schedule | Law. **Seen only as a search summary** (page refused); read it before relying |
| [2020 aflatoxin study](https://pmc.ncbi.nlm.nih.gov/articles/PMC7779968) | Reports GSA limits of 15 ppb (maize) and 20 ppb (groundnut); many samples exceeded them | Open article |
| Ghana Commodity Exchange | Its own maize, rice, soybean grades based on GSA standards (secondary source) | Ask GCX |

What this means for the app: the rubrics in `db/seed.ts` are visual descriptions written for photo
and eye grading. They are **not** GSA grades, and nothing visual can detect aflatoxin or measure
moisture. Say so wherever a grade is shown, and treat a metered reading above 13% on maize as a flag
(after LI 2428 is read).

## Transport and logistics

| Source | Licence | Notes | Use now? |
|---|---|---|---|
| OpenStreetMap roads | ODbL | Distances and routing; surface data uneven | Yes |
| [World Bank Ghana roads](https://datacatalog.worldbank.org/search/dataset/0039327/ghana-roads) (2017) | CC BY 4.0 (search summary) | Surface and condition; old | With caution |
| [GPRTU/GRTCC fare notice](https://www.citinewsroom.com/2026/09/gprtu-grtcc-announce-new-fares-for-trotros-taxis-and-inter-city-services/), Sep 2026 | News report | 8% rise from 26 Sep 2026; mainly passenger fares, no haulage rate table found | Signal only |

No open dataset of farm-produce haulage rates, truck availability or warehouses was found. Transport
prices must come from drivers' own quotes, as `VISION.md` §9 requires.

## Units

The World Bank/FAO series quote maize per 100 kg, millet per 93 kg, sorghum per 109 kg, cassava per
91 kg. The app's registry gives fixed weights per unit (`db/seed.ts`). These are market conventions,
not what every bag weighs. Show conversions as approximate and record scale weights when available.

## What to do next

1. Write to MoFA SRID for current weekly market prices and written reuse terms.
2. Start a weekly price collection in the pilot district (crop, market, unit, weighed kilos, date)
   and send it to the existing `POST /api/feeds/prices`. This is the only free route to current,
   local, observed prices.
3. Read the World Bank file's columns and terms; if adopted, show it as "World Bank estimate" with
   month and market, never as a quote, and backtest it against our own collection.
4. Buy GS 211 and read LI 2428 before any grade is described as meeting a standard.

## Open questions

- Newest Ghana month in FAO FPMA, and whether it has market-level wholesale rows.
- Whether MoFA, GSS, AGRA or GCX permit reuse in a commercial service.
- Which World Bank values after July 2023 are observed and which are imputed.
- Whether GSS still publishes regional median food prices per kilo (an April 2023 edition exists).
