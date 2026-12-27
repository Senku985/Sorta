# Sorta

A WhatsApp bot that keeps what you send it and sorts it into the right place.

Lecture slides, a photo of the board, a grocery list, someone's phone number: forward it to Sorta and carry on. Class files land in a Google Drive folder for each course. Everything can be found again from the chat.

```
You:    [GET209 week 3.pdf]
Sorta:  Saved GET209 week 3.pdf to GET209.

You:    rice, eggs, milk
Sorta:  Saved to Groceries.

You:    [scan.pdf]
Sorta:  Where should "scan.pdf" go?   > GET209  > GET207  > Groceries

You:    find GET207 laplace
Sorta:  [Laplace_slides.pdf]
```

**Why it exists.** Course material arrives in busy WhatsApp groups and gets buried. Filing it into Drive by hand was tried first, and it was tedious enough to be worth automating.

**Status.** First version, for one person, live since 27 December 2026 on WhatsApp's test number, Vercel, Neon and Google Drive.

## What it does

| You do this | Sorta does this |
|---|---|
| Send a note, photo or file | Saves it, and says where |
| Send something unclear | Asks, with its best guesses first |
| Send many files at once | Replies once, and asks one question about all the unclear ones |
| Type a category's name after being asked | Files everything it just asked about |
| Reply `move to GET207` to an item | Moves it, in Drive too |
| Use a name like `Home / Repairs` | Makes a folder inside a folder |
| Send `move category Repairs to Home / Repairs` | Moves everything in a category |
| Send `rename category Repairs to Painting` | Renames it, in Drive too. `rename file scan to Week 3` works the same way |
| Reply `rename to Week 3 slides` to an item | Renames that one |
| Reply to a sorted file with just a name | Asks if it's a file name, a category or a note |
| Send `help` | Explains the commands, with a menu of buttons |
| Send `menu` | Shows just the menu. Some buttons answer at once, others type the start of a message for you to finish |
| Send `find laplace slides` | Sends the file, or a list if several match |
| Send `find not sorted` | Lists what still needs a category |
| Send `list` | Shows each category, and how many files and notes are in it |
| Reply `delete` to an item | Deletes it. Files go to Drive's trash for 30 days |
| Send `delete category Repairs` | Asks first, then deletes it with everything in it |
| Send the same file again | Tells you where you already have it |
| Send a password | Refuses to keep it |

## How it works

```mermaid
flowchart LR
  You <--> WhatsApp
  WhatsApp <--> Bot[Sorta on Vercel]
  Bot <--> DB[(Postgres: what and where)]
  Bot <--> Drive[Google Drive: the files]
```

### How it decides where things go

The rules run in this order, and the first one that settles it wins.

**Files**
1. The caption names a category or a course code.
2. The file name has a course code.
3. One course code makes up most of the codes inside the PDF, Word or PowerPoint file.
4. Otherwise, ask.

**Notes**
1. The note starts with a label, like `Groceries: rice`.
2. It mentions a course code you already use.
3. The words vote. Each word votes for the categories that have used it before. If at least half the words are familiar and one category takes 70% of the votes, it wins.
4. Otherwise, ask.

Your answers become the history that later votes use, so Sorta asks less over time. A new category is only created when you say so.

There is no AI model involved. These rules cost nothing, keep notes private, and can always explain their answer. If Sorta turns out to ask too often, a model could replace the voting step in `src/sorting.ts` without touching the rest.

Photos are sorted by caption, or by asking. Reading the text in photos (OCR) is left for later. The database already has a place for that text.

### The data model

```mermaid
erDiagram
  users ||--o{ space_members : "belongs to"
  spaces ||--o{ space_members : "has"
  spaces ||--o{ categories : "has"
  categories |o--o{ categories : "is inside"
  categories |o--o{ items : "holds"
  files |o--o{ items : "is in"
  items |o--o{ messages : "is about"
```

| Table | What it holds |
|---|---|
| `users` | People, by WhatsApp number |
| `spaces` | A private "just me" space, or a class |
| `space_members` | Who is in a space: owner, editor or reader |
| `categories` | GET209, Groceries, Workouts |
| `items` | Each thing saved: a note, document or photo |
| `files` | What a file is, identified by its contents |
| `messages` | Each WhatsApp message handled or sent, and the item it was about |

- **Everything is an item.** A grocery list is an item with text. A PDF is an item with a file. New kinds of notes don't need new tables.
- **Categories are rows, not code.** Adding "Recipes" doesn't change the app.
- **A category can sit inside one other category.** `parent_id` points to the parent, so `GET209 / Past questions` is two rows. It stops at one level to keep filing quick. Sorta only picks an inner category when you name it, because guessing between "Notes" and "Past questions" would often be wrong.
- **One category per item.** This keeps sorting and Drive folders simple. An empty category means "still need to ask".
- **Files are separate from items.** Sharing a file with a class later adds a second item that points to the same file.
- **`messages` does two jobs.** WhatsApp can deliver a message twice, and the primary key makes it count once. It also lets `move to GET207` find the item you replied to. A question about a whole batch has no single item, so that column stays empty.

**Class spaces are ready in the data, not in the bot.** A class space has a level, a session (like 2026/27) and a status. When a class moves on, its space can be archived and juniors can join it as readers. Only owners and editors will be able to add things.

### Choices worth explaining

- **Files live in your own Google Drive.** It has free space, and you can browse it without Sorta or open the files in tools like NotebookLM. Postgres remembers what each file is and where it went. Text notes are not files, so they live in Postgres.
- **Sorta can't see the rest of your Drive.** It asks for Google's `drive.file` permission, which only covers files it created. That also means it can't use course folders you made by hand, so it makes its own inside a `Sorta` folder.
- **Folders are found by name.** If you delete one, Sorta makes it again. If you rename or move one in Drive, Sorta starts a new one in the old place, so use `rename` and `move` in the chat instead.
- **Files can be deleted in Drive without telling Sorta.** It checks before it opens a file, and says so if the file is gone. Send the file again and it goes back to where it was.
- **It is saved completely or not at all.** A file is uploaded first, then recorded in one database transaction. If Drive is down, nothing is recorded, Sorta says so, and you send it again.
- **Slow work runs side by side, quick work takes turns.** Files upload to Drive at the same time. Database changes and new folders happen one at a time for each person, so forwarding ten PDFs at once can't create the same folder twice.
- **A batch gets one reply.** Sorta waits 20 seconds after each file, because photos can trickle in on a slow network, and only the last one speaks up. The first version replied to every photo, and WhatsApp blocked it for sending too many messages when 64 arrived together.
- **As few replies as possible, and none to strangers.** WhatsApp charges for replies beyond a free allowance.

**Built with** TypeScript, [Hono](https://hono.dev) for the web server, and plain SQL through `pg`. There is no ORM, so the database design is readable in [a few short files](migrations/).

## What it costs

Checked on 26 December 2026.

| Service | Free allowance | What happens after |
|---|---|---|
| WhatsApp Cloud API | Receiving is free. 1,000 replies a month per number | About $0.0067 a reply in Nigeria. With no payment method added, replies stop until the next month ([rates](https://chatmaxima.com/blog/whatsapp-service-message-pricing-october-2026/)) |
| Vercel Hobby | 1 million requests a month, for personal use | The feature pauses ([comparison](https://flaviocopes.com/hosting-free-tiers/)) |
| Neon Postgres | 1 GB. Sleeps when idle and wakes by itself | [Plan details](https://neon.com/guides/neon-vs-supabase-free-plan) |
| Google Drive | The storage in your Google account | Uploads fail and Sorta tells you |

Neon was picked over Supabase because Supabase pauses a free database after a week without use, and you have to wake it by hand. Any Postgres works.

## Try it on your computer

You need Node 22.18 or newer, and Postgres. Node 26 also works, though `npm install` warns about it. No WhatsApp or Google account is needed.

```bash
npm install
cp .env.example .env      # fill in the first three settings
createdb sorta
npm run db:migrate        # creates the tables
npm run db:setup          # adds you and three starter categories
npm run chat              # talk to the bot in your terminal
```

In the chat, `/file slides.pdf` sends a file and `/reply move to GET207` replies to the last message. Files go in `local-files/` instead of Drive.

## Put it on WhatsApp

1. **Database.** Create a project on [Neon](https://neon.com). Put its connection string in `.env`, then run `npm run db:migrate` and `npm run db:setup`.
2. **Google Drive.** In [Google Cloud](https://console.cloud.google.com), turn on the Drive API. Set up the consent screen in Personal mode if Google offers it. Otherwise choose External, add your home page and [privacy policy](PRIVACY.md) links under Branding, and publish the app before you log in: in Testing mode the login [expires after 7 days](https://support.google.com/cloud/answer/15549945). Create an OAuth client of type "Desktop app", add its id and secret to `.env`, and run `npm run google:login`.
3. **WhatsApp.** Create an app at [Meta for Developers](https://developers.facebook.com) and add WhatsApp. Meta gives you a free test number that can message up to five people you list, so add yourself. Create a permanent token through a system user, because the first token shown expires quickly. Give that user full control of the app, the WhatsApp account and the Messaging account, or replies fail with "Authorization Error".
4. **Hosting.** Import the repository on [Vercel](https://vercel.com/new) and add every setting from `.env.example` except the two `OWNER_` ones.
5. **Connect them.** In Meta's webhook settings, enter `https://<your-app>.vercel.app/webhook` and your verify token, then subscribe to `messages`. Add your privacy policy link under App settings and publish the app, because Meta may hold back messages until it is live.
6. **Check it.** Run `npm run check -- <Messaging account id>`. It tests every setting and links your Meta app to your WhatsApp account, which Meta needs before it sends any messages.

When an update adds a file to `migrations/`, run `npm run db:migrate` before you merge it. The running version keeps working with the new tables, but the new version doesn't work with the old ones.

To leave the test number later, you need a phone number that isn't in use on WhatsApp.

## Working on the code

```
migrations/          the database design, in SQL
src/sorting.ts       the sorting rules, with no database or network
src/bot.ts           what the bot does with each message
src/menu.ts          the buttons under "menu" and "help"
src/db/              every database query
src/whatsapp.ts      talking to WhatsApp
src/google-drive.ts  talking to Google Drive
src/routes.ts        the web addresses that Meta calls
scripts/             setup commands and the terminal chat
```

```bash
createdb sorta_test
TEST_DATABASE_URL=postgres://localhost:5432/sorta_test npm test   # wipes this database
npm run lint && npm run typecheck
```

## What's next

1. Run it on the live services for a few weeks, and count how often it asks.
2. Class spaces: share an item, invite course reps, hand a space over to juniors.
3. Reading the text in photos, and voice notes.
