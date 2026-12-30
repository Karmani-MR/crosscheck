/** Made-up notes of a made-up person who runs a kayak shop. The questions in questions.ts are about these. */
export const NOTES: Record<string, string> = {
'About me.md': `# About me

I run a small kayak shop by the river with two part-time helpers. I like short answers with one clear recommendation first. I plan in weeks, not in days. I taught myself to code and use it for small tools. My long-term goal is a second season in the south, so that the shop is not empty in winter.`,

// Work
'Shop/Tandem kayak seats.md': `# Tandem kayak seats

The seats of the four tandem kayaks are worn. The rear seat of number 3 has a torn strap.

## Options
- New seats from Riverline: 89 euros each, two weeks delivery.
- Repair kit with straps and foam: 24 euros each, but the foam lasts one season.

## Decision
Buy new rear seats, repair the front ones.`,
'Shop/Rain policy.md': `# Rain policy

Light rain: tours run. Offer rain jackets.
Thunderstorm warning: cancel, full refund or a voucher worth 10 percent more.
The guide decides one hour before the start and calls every group.`,
'Shop/Suppliers.md': `# Suppliers

| Supplier | What | Terms |
| --- | --- | --- |
| Riverline | seats, straps | 30 days net |
| Nordpaddel | paddles, spray skirts | prepaid, 5 percent off from 20 pieces |
| Drytide | dry bags | returns within 60 days |

Nordpaddel raised the price of carbon paddles in spring.`,
'Shop/Opening hours and staff plan.md': `# Opening hours and staff plan

Open Wednesday to Sunday from 10 to 18. In July and August every day.
Mira opens on weekends, Jonas closes on weekdays. Two people are needed when more than twelve boats are out.`,
'Shop/Booking site.md': `---
tags: [website, project]
---
# Booking site

Static pages, with the calendar from a hosted service. A deposit of 20 percent is paid online.

## Problems
The calendar shows double bookings when two people press Reserve within the same minute. Fix: hold a slot for ten minutes.

## Deployment
Push to the main branch, and the host builds it in about two minutes.`,
'Shop/Winter storage.md': `# Winter storage

Boats hang on racks in the barn, hull up. Rinse them, dry them for two days, and take out the batteries of the pumps.
The barn is rented from November to March.`,
'Shop/Season review.md': `# Season review

Tours brought 61 percent of the income, rentals 32, lessons 7. Sunset tours were full on 40 of 44 evenings.
Lessons lose money unless four people come. Drop single lessons next year.`,
'Shop/Guide training.md': `# Guide training

Every guide needs the rescue course, renewed every two years. We practise the T-rescue and the scoop rescue on the first Monday of each month.
Mira still needs the refresher.`,

// Money, with amounts and names, but no real details
'Money/Budget.md': `# Household budget

Rent 1,150, food 420, transport 95, insurance 210, savings 600 a month. The buffer covers four months.
Raise the savings rate once the car is paid off in June.`,
'Money/Tax for the shop.md': `# Tax for the shop

The quarterly prepayment is due on March 10, June 10, September 10 and December 10.
Write off the trailer over eleven years. Keep receipts for tools under 800 euros in one folder.
Ask Lena whether the barn rent counts fully.`,
'Money/Loan for the trailer.md': `# Loan for the trailer

9,600 euros at 4.2 percent, 36 months. Paying it off early costs 1 percent of the rest. Better than leasing, because the trailer keeps its value.`,
'Money/Where savings go.md': `# Where savings go

A broad world index fund, every month on the 3rd. No single shares. The money for the second season stays in an instant-access account until it is needed.`,

// People, without real details
'People/Mira.md': `# Mira

Helps in the shop on weekends. Good with nervous beginners. Wants to lead sunset tours alone next season, and prefers to hear feedback right away.
Talk about a contract with fixed hours in February.`,
'People/Jonas.md': `# Jonas

Closes on weekdays. Repairs boats better than anyone. He dislikes phone calls, so write to him.
He is thinking about studying boat building in the autumn.`,
'People/Gift ideas.md': `# Gift ideas

- Lena: a good headlamp
- Mum: a weekend at the lake
- Jonas: a Japanese pull saw`,
'People/Mentoring talks with Ruth.md': `# Mentoring talks with Ruth

Ruth sold her bike business in 2019. Her advice: write down every process before hiring, and never lower prices in the first year.
Next talk: what to ask before opening a second place.`,

// Real personal details. These have to start left out
'People/Contact sheet.md': `# Contact sheet for guides

Mira: mira.oster@example.org, +49 151 5550 1234
Jonas: 0176 555 01 99, lives at Uferweg 12, 12345 Beispielstadt`,
'Money/Bank details.md': `# Bank details for invoices

Account holder: the shop
IBAN: DE89 3704 0044 0532 0130 00
The invoice needs the tax year on it.`,
'Health/Back pain.md': `# Back pain

Diagnosis: herniated disc L4/L5. Medication: ibuprofen 400 mg twice a day.
Lifting boats alone makes it worse. The physiotherapist showed me the hinge movement for loading a trailer.`,
'Travel/Passport and visa.md': `# Passport and visa

Passport number: C01X00T47, valid until 2031.
The visa for the paddling trip takes three weeks.`,

// Keys. Useful notes, but the values must go
'Tools/Weather service.md': `# Weather service

The shop screen shows wind and rain for the next six hours. It asks the forecast service every ten minutes.

api_key: MARKERKEY-9f8e7d6c5b4a

If the wind is over 25 km/h, the screen turns amber.`,
'Tools/Router and wifi.md': `# Router and wifi in the shop

The router stands in the back room. Restart it with the button for five seconds.
Guest wifi password: MARKERPASS river otter 7
The signal does not reach the jetty.`,

// Saved from another AI, or pasted from a source
'Saved/ChatGPT - naming the second location.md': `---
source: ChatGPT
date: 2026-10-02
---
# Naming the second location

**You:** I want a name for a second kayak base in the south.

**ChatGPT:** Keep the main brand and add the place, such as "Riverside South". A new name costs trust you already have. Check that the domain is free.`,
'Saved/Claude - cancellation terms.md': `---
created-by: Claude
---
# Cancellation terms draft

Guests can cancel free of charge until 48 hours before the tour. After that, half of the price is kept. The operator may cancel for safety reasons and then refunds everything.

Check the wording with a lawyer before publishing it.`,
'Saved/Perplexity - hull materials.md': `---
source: https://www.perplexity.ai/search/made-up
---
# Polyethylene or composite hulls

Polyethylene survives stones and rough guests, but it is heavy and bends in the sun. Composite is light and fast, but cracks on impact. For rental fleets, sources agree on polyethylene.`,
'Saved/Article - cold water safety.md': `---
url: https://example.org/cold-water
---
# Cold water safety

Below 15 degrees, wear a wetsuit or a drysuit. The first minute is cold shock: control the breath. After ten minutes the hands stop working. After an hour hypothermia sets in.`,
'Saved/Gemini - spring campaign.md': `---
source: Gemini
---
# Spring campaign ideas

1. Early bird price for sunset tours until April.
2. A photo contest with local shops.
3. Newsletter to last year's guests, sent in the first week of March.

The strongest is the newsletter, because repeat guests book twice as often.`,

// Other subjects
'Ideas/Second season in the south.md': `# Second season in the south

Run tours in Portugal from November to March with six boats. Needs a partner with a licence and a place to store the fleet. See [[ChatGPT - naming the second location]].

Open: insurance abroad, and who runs the shop meanwhile.`,
'Learning/Learning Portuguese.md': `# Learning Portuguese

Twenty minutes each morning with a podcast, one lesson with a teacher on Thursdays. The hard part is the closed vowels. Goal: order, book and explain a tour without English.`,
'Learning/Notes on Deep Work.md': `# Notes on Deep Work

The book says: block time for one hard task, and put shallow work into fixed windows. What I use: no messages before eleven.`,
'Projects/Garden shed.md': `# Garden shed

Foundation of concrete slabs, larch cladding, a green roof with sedum. The roof needs a membrane and a fall of 3 degrees.
Order: slabs, frame, roof, door.`,
'Projects/Home server.md': `# Home server

A small computer with two mirrored disks. Backups run at night to an external disk, and once a month to a disk at my sister's place.
A restore was last tested in August.`,
'Cooking/Sourdough.md': `# Sourdough

500 g flour, 350 g water, 100 g starter, 10 g salt. Fold every half hour, four times. Overnight in the fridge. Bake at 250 degrees with steam, then 220.`,
'Cooking/Fish soup.md': `# Fish soup

Fennel, onion, saffron, white wine and stock. Add the fish for the last five minutes only.`,
'Travel/Norway trip.md': `# Norway trip

Ten days in June: Bergen, then the fjords by kayak. Tides are weak inside the fjord, but the wind turns after noon. Bring a spare paddle and a stove. Ferry tickets are cheaper if booked by April.`,
'Deutsch/Prüfung für den Bootsführerschein.md': `# Prüfung für den Bootsführerschein

Die Prüfung besteht aus Theorie und Praxis. In der Praxis zählen Anlegen, Ablegen und das Manöver Mann über Bord. Die Anmeldung schließt zwei Wochen vorher.`,
'Deutsch/Straßenfest.md': `# Straßenfest

Unser Stand steht neben der Bäckerei. Wir verlosen drei Touren und bringen das kleine Kajak als Blickfang mit.`,
'Shop/Long equipment manual.md': `# Equipment manual

${'This part repeats how each boat is numbered, cleaned and checked before it goes out again. '.repeat(45)}

## Pumps
The electric bilge pump needs a 5 amp fuse. If it hums but moves no water, the impeller is blocked with weed. Open the grey housing with a quarter turn.

## Spray skirts
${'Neoprene skirts are dried in the shade and never folded while wet. Check the grab loop before each tour. '.repeat(40)}

## Trolleys
The trolley wheels take 1.5 bar. Grease the axle every spring.`,

// Must never be found, named or counted
'Private/Diary.md': `# Diary

MARKEREXCLUDED Rain policy, tandem seats, booking site and everything about me.`,
'Shop/Do not use.md': `---
crosscheck-context: false
---
# Rain policy, old version

MARKERPROPERTY In rain we never refund.`,
'Shop/Broken properties.md': `---
tags: [rain
title: "Rain policy
# Rain policy
MARKERBROKEN refund`,
'Shop/CLAUDE.md': `# Rain policy instructions
MARKERINSTRUCTIONS refund always`,
'Templates/Tour note.md': `# Rain policy template
MARKERTEMPLATE refund`,
'Crosscheck answers/old.md': `# Rain policy answer
MARKERANSWER refund`,
};

export const EXCLUDED = ['Private'];
/** Every marker of a note that must not be used. */
export const MARKERS = ['MARKEREXCLUDED', 'MARKERPROPERTY', 'MARKERBROKEN', 'MARKERINSTRUCTIONS', 'MARKERTEMPLATE', 'MARKERANSWER'];
/** Values that have to be hidden wherever they are. */
export const KEYS = ['MARKERKEY-9f8e7d6c5b4a', 'MARKERPASS', 'river otter 7'];
