# Privacy policy

Last updated: 26 December 2026

Sorta is a personal WhatsApp bot and a student portfolio project. It keeps the notes, photos and files its owner sends it, and sorts them into categories. For now, it has one user: the person who runs it.

## What it keeps

- The owner's name and WhatsApp number.
- The notes, photos and files they send, with captions, file names and the text found inside documents.
- The IDs of messages it has handled, so nothing is saved twice.

Messages from anyone else are ignored and not saved.

## Where it is kept

- Files go in the owner's own Google Drive, in a folder called Sorta.
- Notes, and details about each file, go in a private PostgreSQL database.
- Messages pass through WhatsApp, which is run by Meta, and the server that hosts the bot. The server's error logs can include message IDs and technical details of a failure.

## How it uses Google Drive

Sorta asks for one Google permission, `drive.file`. It lets Sorta create files and folders, and open, move and trash the ones it created. It can't see anything else in the Drive.

Sorta uses this access only to store, sort and send back the owner's files. It doesn't sell the data, use it for advertising, use it to train AI models, or share it with anyone beyond the services above that make the bot work.

## Removing data and access

- Reply `delete` to anything in the chat. It is removed from the database, and files go to Google Drive's trash.
- Delete files from Google Drive at any time.
- Remove Sorta's access in your [Google Account's connections](https://myaccount.google.com/connections).
- Anything else in the database is deleted by the person running Sorta.

## Questions

[Open an issue](https://github.com/Senku985/Sorta/issues) on GitHub. Issues are public, so leave out anything private.
