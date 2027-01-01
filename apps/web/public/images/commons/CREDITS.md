# Sample produce photos: credits

Six photos from [Wikimedia Commons](https://commons.wikimedia.org/), downloaded once with the
owner's approval (2027-01-01) and self-hosted here, never hotlinked. Each file here is **resized
from the original**: at most 1280 px on its long side, turned upright, recompressed as a JPEG at
quality 82, with its metadata removed. The script that made them is
`apps/server/scripts/make-commons-photos.ts`.

Every original is licensed [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). A
resized copy is an adaptation, so **these copies are shared under the same licence, CC BY-SA 4.0**,
with the same attribution. The app credits each one ("Photo: author · CC BY-SA 4.0", linked to its
source page) wherever it is shown.

| File | Shows | Author | Licence | Source page |
| --- | --- | --- | --- | --- |
| yellow-corn.jpg | Maize | Rahimatu03 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [File:Yellow_Corn.jpg](https://commons.wikimedia.org/wiki/File:Yellow_Corn.jpg) |
| fresh-tomatoes-for-sale.jpg | Tomatoes | Tenaciuos Ntaawa | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [File:Fresh_Tomatoes_for_sale.jpg](https://commons.wikimedia.org/wiki/File:Fresh_Tomatoes_for_sale.jpg) |
| mini-yam-market-funsi.jpg | Yams at a market in Funsi, Upper West Region | Dnshitobu | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [File:A_mini_yam_market_at_Funsi_in_the_Upper_West_Region_of_Ghana.jpg](https://commons.wikimedia.org/wiki/File:A_mini_yam_market_at_Funsi_in_the_Upper_West_Region_of_Ghana.jpg) |
| dry-rice.jpg | Rice | Hajia Hijjah | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [File:Dry_Rice.jpg](https://commons.wikimedia.org/wiki/File:Dry_Rice.jpg) |
| basket-of-onions.jpg | Onions in a basket, some damaged | Edithobayaa1 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [File:A_basket_of_onions_in_Ghana.jpg](https://commons.wikimedia.org/wiki/File:A_basket_of_onions_in_Ghana.jpg) |
| red-onion-sprouting.jpg | A soft, sprouting red onion (photographed in Norway, not Ghana) | Wolfmann | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [File:Red_onion_bulb_soft_and_sprouting_after_being_stored_in_light._Net_packaging._Norway,_September_2017.jpg](https://commons.wikimedia.org/wiki/File:Red_onion_bulb_soft_and_sprouting_after_being_stored_in_light._Net_packaging._Norway,_September_2017.jpg) |

## How F2M uses them

- **Demo world listings.** The made-up farmers' maize, tomato, yam, rice and onion listings show
  these photos so the demo market looks real. A listing photo is not graded: no seeded listing
  carries an AI grade.
- **"Use a sample photo"** (demo mode only). On an order's pickup step a presenter can pick one
  of these instead of taking a photo, and grade it live with whichever grader is configured.
- None of these shows a specific F2M farmer's produce, and none was taken by an F2M user.
- A photo stored from one of these files keeps the name `photos/commons/<file>`, which is how
  screens know to show its credit.
