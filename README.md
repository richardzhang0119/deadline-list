# To-do List reminder job

Sends reminders for [To-do List](https://richardzhang0119.github.io/deadline-list/) a day and
2 hours before each deadline. GitHub Actions runs it about once an hour (`.github/workflows/`).

The website itself is published on the `gh-pages` branch. This branch is copied from the app's
source project by `scripts/deployReminderJob.sh`; change it there, not here.
