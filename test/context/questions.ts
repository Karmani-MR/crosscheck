/**
 * Written, with the right notes, before any search code existed. `right` holds the notes that help, the first one most.
 * `fine` holds notes on the same subject that are no mistake. Everything else in the list is an irrelevant note.
 * With no right note, the list has to be empty. The questions with `aside` were not looked at while the search was tuned.
 */
export interface Asked { question: string; right: string[]; fine?: string[]; aside?: true }

export const QUESTIONS: Asked[] = [
  { question: 'Which seats should I buy for the tandem kayaks?', right: ['Shop/Tandem kayak seats.md'], fine: ['Shop/Suppliers.md'] },
  { question: 'What do we do with a tour when a thunderstorm is announced?', right: ['Shop/Rain policy.md'], fine: ['Saved/Claude - cancellation terms.md'] },
  { question: 'Why does the calendar on our booking page show double bookings?', right: ['Shop/Booking site.md'] },
  { question: 'How did the last season go, and which tours made money?', right: ['Shop/Season review.md'], fine: ['Ideas/Second season in the south.md'] },
  { question: 'What did ChatGPT suggest as a name for the second location?', right: ['Saved/ChatGPT - naming the second location.md'], fine: ['Ideas/Second season in the south.md'] },
  { question: 'When can guests still cancel for free?', right: ['Saved/Claude - cancellation terms.md'], fine: ['Shop/Rain policy.md'] },
  { question: 'Is polyethylene or composite better for rental boats?', right: ['Saved/Perplexity - hull materials.md'], fine: ['Shop/Winter storage.md'] },
  { question: 'When is the quarterly tax payment due?', right: ['Money/Tax for the shop.md'] },
  { question: 'Should I pay off the trailer loan early?', right: ['Money/Loan for the trailer.md'], fine: ['Money/Tax for the shop.md'] },
  { question: 'How much do I save each month?', right: ['Money/Budget.md', 'Money/Where savings go.md'], fine: ['Money/Loan for the trailer.md'] },
  { question: 'What should I talk about with Mira in February?', right: ['People/Mira.md'], fine: ['Shop/Guide training.md', 'Shop/Opening hours and staff plan.md', 'People/Contact sheet.md'] },
  { question: 'The electric pump hums but moves no water. What now?', right: ['Shop/Long equipment manual.md'], fine: ['Shop/Winter storage.md'] },
  { question: 'Wann schließt die Anmeldung für die Prüfung?', right: ['Deutsch/Prüfung für den Bootsführerschein.md'] },
  { question: 'What wind speed turns the shop screen amber?', right: ['Tools/Weather service.md'], fine: ['Travel/Norway trip.md'] },
  { question: 'What did the physiotherapist say about lifting boats?', right: ['Health/Back pain.md'], fine: ['Shop/Winter storage.md'] },
  { question: 'How do I bake bread with my starter?', right: ['Cooking/Sourdough.md'] },
  { question: 'Who won the football world cup in 1998?', right: [] },
  { question: 'Explain how photosynthesis works.', right: [] },
  { question: 'Do you have access to the Obsidian vault?', right: [] },
  { question: 'Thanks, that helps. Can you make it shorter?', right: [] },

  { question: 'What advice did Ruth give me about hiring?', right: ['People/Mentoring talks with Ruth.md'], aside: true },
  { question: 'How long can someone survive in cold water without a drysuit?', right: ['Saved/Article - cold water safety.md'], aside: true },
  { question: 'Which idea was the strongest for the spring campaign?', right: ['Saved/Gemini - spring campaign.md'], aside: true },
  { question: 'Was brauchen wir für das Strassenfest?', right: ['Deutsch/Straßenfest.md'], aside: true },
  { question: 'Which supplier gives a discount on paddles?', right: ['Shop/Suppliers.md'], fine: ['Travel/Norway trip.md'], aside: true },
  { question: 'What is still open for the season in Portugal?', right: ['Ideas/Second season in the south.md'], fine: ['Learning/Learning Portuguese.md', 'Shop/Season review.md'], aside: true },
  { question: 'How are the backups of the home server done?', right: ['Projects/Home server.md'], aside: true },
  { question: 'How do we store the boats in winter?', right: ['Shop/Winter storage.md'], fine: ['Ideas/Second season in the south.md'], aside: true },
  { question: 'What does the roof of the shed need?', right: ['Projects/Garden shed.md'], aside: true },
  { question: 'How often does the rescue course have to be renewed?', right: ['Shop/Guide training.md'], aside: true },
  { question: 'Write a haiku about autumn leaves.', right: [], aside: true },
  { question: 'What is the capital of Mongolia?', right: [], aside: true },
];

export const ABOUT_ME = 'Tell me everything you know about me';

/** Asked in other words than the notes use. Written after the first result, before the first run of these, and never tuned for. */
export const OTHER_WORDS: Asked[] = [
  { question: 'Which hull survives beginners who hit rocks?', right: ['Saved/Perplexity - hull materials.md'] },
  { question: 'Do we give the money back in bad weather?', right: ['Shop/Rain policy.md'], fine: ['Saved/Claude - cancellation terms.md'] },
  { question: 'Who works on Saturday?', right: ['Shop/Opening hours and staff plan.md', 'People/Mira.md'] },
  { question: 'Is my data safe if a disk dies?', right: ['Projects/Home server.md'] },
  { question: 'How should I invest?', right: ['Money/Where savings go.md'] },
  { question: 'What present would Jonas like?', right: ['People/Gift ideas.md'], fine: ['People/Jonas.md'] },
  { question: 'Wie verhindere ich doppelte Buchungen?', right: ['Shop/Booking site.md'] },
  { question: 'Where are the canoes kept when it is cold?', right: ['Shop/Winter storage.md'], fine: ['Saved/Article - cold water safety.md'] },
  { question: 'What did we pay for the trailer?', right: ['Money/Loan for the trailer.md'], fine: ['Money/Tax for the shop.md'] },
  { question: 'How should I plan my mornings?', right: ['Learning/Notes on Deep Work.md'], fine: ['Learning/Learning Portuguese.md'] },
];
