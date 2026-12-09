# Security

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's **private vulnerability reporting**: go to the **Security** tab of this repository and choose **Report a vulnerability**. I aim to reply within a week.

## Scope and design notes

sermon-cli is a command-line tool run by the person who publishes; it runs no server. The things worth protecting are:

- **Credentials in `.env`**: database URL, R2 keys, Home Assistant and Claude tokens. Keep `.env` out of Git (it's ignored by default), readable only by you, and give the R2 token access to one bucket only.
- **The R2 bucket**: everything in it is public through the feed's address, by design. Don't upload anything there that isn't meant for listeners.
- **External commands**: yt-dlp, ffmpeg and ffprobe run with argument arrays and no shell, and YouTube URLs and times are validated before use. Reports of ways round this are very welcome.
- **The LLM's reply** (`auto`) is treated as untrusted: it's parsed and validated against the video's length and your speaker and series lists before anything is saved, and nothing is published without `approve`.
- **podcast-proxy** serves objects from the bucket read-only (GET and HEAD).
