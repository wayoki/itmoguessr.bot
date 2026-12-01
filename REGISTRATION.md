# Registration, /info and join greetings

Registration is **disabled by default**. Publishing or releasing this code does not authorize or enable collection. With `REGISTRATION_REQUIRED=true`, private game commands and vote callbacks require an approved registration. Registration, privacy controls and draft cleanup remain available. Existing administrators and the scheduler are exempt. Existing game calculations, editable vote semantics and rating rules are unchanged. Historical players are not automatically treated as approved; an administrator must review their registrations too.

## Data flow

In private chat: `/register` → processing/publication notice → six fields: six ASCII-digit ISU (or a dash for people outside ITMO), short first name, faculty, course 1–4 or master’s years 1–2, integer Pro ELO or dash, one cropped myITMO photo. People outside ITMO are automatically approved after name and ELO; only ITMO applicants wait for manual approval. People outside ITMO provide only the dash, short name and ELO; faculty, course and screenshot are skipped. Multiple non-ITMO members can have NULL ISU without a uniqueness conflict. No extra confirmation button or public-card question is shown. The first valid ISU response after the notice records the notice text and consent timestamp; public display is included in that notice. No OCR is performed; the administrator verifies the name and ISU manually. Photos are sent through Telegram file IDs without downloading image bytes to Drive.

The bot sends the administrator one protected photo with the application fields in its caption (a text card for guests without a screenshot) with a `tg://user?id=…` profile link and **✅ Добавлен в ИСУ** for ITMO students or **✅ Одобрить заявку** for non-ITMO members. Only the **first existing `ADMIN_IDS` entry** can confirm, and only from the associated card in that administrator's private chat. A confirmation marks the application; it does not write to the university's ISU system. Repeated confirmation cannot produce a second approval. `/register` resumes a draft or returns the existing status. `/cancel` deletes an unfinished draft; it does not delete a submitted/approved application or open another one.

An ISU has a unique constraint across drafts and submitted applications; Telegram ID is the primary key. Reservations are freed on cancellation and agreed expiry. Deduplication applies while the application is retained; after the owner-approved retention period the application is deleted, so permanent membership deduplication requires the club's authoritative member register.

The faculty prompt asks for uppercase and stores the answer in uppercase. The course prompt offers six inline buttons: 1, 2, 3, 4, 1 магистр, 2 магистр. Master’s year 1 advances to year 2, then to `?`. Courses advance at 00:00 Moscow time on September 1. The stored academic-year checkpoint accounts for all skipped years, does not move backwards, and maps anything above course 4 to `?`. Maintenance runs after existing game work; `/info` also catches up before reading a card.

## Public cards

`/info @username` (including `/info@itmoguessr_bot @username`) works only in the configured club group. It shows **short name, faculty, course and ELO**, after the member has completed registration following the publication notice. ISU, screenshot, consent records and moderation status are never selected for this response. Publication is explained in the registration agreement. Withdrawal and deletion requests go to the club contact; the former public-card toggle commands are removed. Existing withheld profiles are not silently made public.

The lookup rechecks the Telegram member's current username, because usernames can change owners. If Telegram cannot verify the member, the bot withholds the card. The bot must be a group administrator for reliable `getChatMember` access; privacy mode can remain enabled because `/info@itmoguessr_bot` is an explicit bot command. People without a username can register but cannot be looked up by `@username`.

When Telegram delivers a `new_chat_members` service message for the configured club group, the bot posts “У нас пополнение!” with a clickable Telegram identity and the short name, faculty, current course and ELO from the private database. ISU and screenshots are excluded. Hidden or missing cards produce a greeting without those fields. Telegram bots are skipped. The event is deduplicated by chat/message/member; uncertain sends are not blindly repeated. Event keys contain no card contents and expire after seven days. The bot needs permission to send group messages and must receive Telegram's join service messages. Already-posted public greetings are Telegram messages; Deletion requests must include any already-posted Telegram messages.

## Storage and activation

The separate `registration.sql` schema must **never** be added to `drizzle`, the game database, public Sheets, exports, GitHub artifacts or Actions logs. The Google runtime opens a distinct `REGISTRATION_FILE_ID` lazily and checks the file and its folder have exactly one permission: the current owner's user/owner permission. Shared drives, additional users, domain/anyone permissions, trashed files and unexpected parents fail closed. These ACL checks do not prove that the Google account or script editors are trustworthy; the owner must review those separately. No secrets or live applicant data belong in the repository.

Owner setup in private Apps Script properties:

| Property | Required value or purpose |
| --- | --- |
| `ADMIN_IDS` | Reuse the existing configuration; first entry receives registration applications. This person must first open the bot in private chat. |
| `REGISTRATION_CHAT_URL` | Existing club-chat link, derived privately from `getChat` when available. Never invent or publish a private invite link. |
| `REGISTRATION_INFO_CHAT` | Existing club group ID from `TELEGRAM_CHANNEL`; verify that it is the general club group. |
| `REGISTRATION_CHANNEL_URL` | `https://t.me/itmoguessr`, from the club site's `src/config.ts`. |
| `REGISTRATION_DISCORD_URL` | `https://discord.gg/3GZCanyZep`, from the same existing site configuration. |
| `REGISTRATION_PRIVACY_NOTICE` | Owner-approved operator identity/contact, withdrawal/deletion/correction process, access and retention/backup arrangements. No placeholder is supplied. |
| `REGISTRATION_REQUIRED` | Set to `true` to require approval before using the bot. |
| `REGISTRATION_RETENTION_POLICY` | `until_withdrawal` keeps completed applications until a deletion request; otherwise configure a numeric lifetime below. |
| `REGISTRATION_SCREENSHOT_POLICY` | `after_approval` removes screenshot references after approval; otherwise configure a numeric timeout below. |
| `REGISTRATION_RETENTION_DAYS` | Owner-approved application lifetime after submission, 1–3650 days. No production default. |
| `REGISTRATION_SCREENSHOT_HOURS` | Owner-approved maximum pending photo-reference lifetime, 1–48 hours. No production default. |
| `REGISTRATION_PROCESSING_CONFIRMED` | Set to `v2` only after review of purpose, operator, recipients, restricted script editors, Google/Telegram handling, retention, deletion, public /info cards and join-greeting arrangements. This is an operator attestation, not automatic legal certification. |
| `REGISTRATION_FOLDER_ID`, `REGISTRATION_FILE_ID` | Separate empty owner-only folder and SQLite file, created by `prepareRegistrationStorage`. |
| `REGISTRATION_ENABLED` | Keep `false` until the above has been reviewed and verified; explicitly set `true` to enable collection. |

`inspectRegistrationConfiguration` in `google/registration-release.gs` can reuse the existing admin/group and privately populate available links. Its logs contain readiness booleans only. If the club chat has no available username/invite link, the owner must supply its real existing invite. Do not copy tokens or all script properties to logs.

The runtime erases inactive drafts after 24 hours, application records after their agreed retention (or on a manually handled deletion request for `until_withdrawal`), and active photo references immediately after moderation (or earlier at the agreed numeric timeout). The owner-selected production process is: deletion/correction/withdrawal requests go to `https://t.me/itmoguessr?direct`; profiles remain until a deletion request; screenshot references are removed after approval. Requests must be authenticated and handled by the administrator, including private Telegram cards and Drive revisions/backups. A pending screenshot can exceed Telegram’s message-deletion age limit before approval; bot storage references are still purged, but Telegram messages may need manual handling. It attempts to delete the applicant's photo message and the administrator's photo message. Telegram may refuse deletion (including its age limits); `cleanup_state=manual` records that manual attention is needed. The administrator's text card remains in private Telegram and must be included in the owner's deletion procedure. Drive revisions/backups and Telegram copies require their own owner-approved handling. The bot cannot promise complete deletion from Telegram. See [Telegram Bot API](https://core.telegram.org/bots/api#deletemessage) and [Drive sharing and inheritance](https://developers.google.com/workspace/drive/api/guides/manage-sharing).

## Release and recovery

1. Run `npm ci`, `npm test`, `python3 -m unittest discover -s test -p 'test_*.py' -v`, `npm run build`, `npm run build:google` and `node --check dist/server/index.js`. CI uses synthetic fixtures only.
2. Publish source and generated `google/dist` assets in a reviewed immutable commit. Run `releaseRegistration_(commit)` in the existing Apps Script project. It checks hashes for core/controller assets, verifies the game snapshot would stay unchanged, records previous immutable bindings, updates only code bindings and forces collection **off**. It does not replace the game data, webhook or timer.
3. Ensure the deployed Apps Script entry uses the private controller (the existing `google/entry.gs` pattern). Run live verification, checking source commit, collection disabled, webhook errors and an autonomous timer tick. Updating repository source alone does not deploy Apps Script.
4. Review the processing policy and restricted access, populate the properties above, and only then run `prepareRegistrationStorage` and explicitly enable collection. Verify a synthetic private application, approval, `/info` privacy and existing game behavior before inviting applicants. Never use real student data in CI or public artifacts.

If Telegram delivery is interrupted, the affected stage becomes `uncertain`. No blind automatic resend occurs. The first admin can use `/registration_retry` in private chat to list opaque application IDs and delivery states. After checking whether the message already arrived, `/registration_retry ID photo повторить` or `/registration_retry ID card повторить` explicitly permits that stage to be retried. Telegram has no send-message idempotency key, so an operator-requested repeat can duplicate a message if the first delivery actually succeeded; it never creates another database application.

Rollback: set `REGISTRATION_ENABLED=false` and restore the previous core/controller/source bindings under the script lock. Keep the same game and private registration files; do not activate an older second bot runtime or discard newer data.
