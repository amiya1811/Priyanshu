# Priyanshu Nishad — Database-Backed Cinematic Video Portfolio

A motion-driven portfolio website for **Priyanshu Nishad** (Video Editor | Motion Graphics Designer | Content Creator, Bengaluru, Karnataka), backed by a single self-contained **SQLite database** (`database/portfolio.db`) with **HTTP 206 byte-range video streaming**, Light/Dark theme switching, Contact Me inbox storage, and a secret authenticated **Studio Settings** console.

## Key Features

- **Zero Loose Media Folders**: All **33 portfolio videos**, **33 cover thumbnails**, portrait cutout (`priyanshu-portrait.png`), skyscape (`hero-sky.jpg`), background music (`bg-music.mp3`), contact inquiries, and admin credentials live inside `database/portfolio.db`.
- **Circular 3D Preloader & Live Revolving Carousel**: Odometer `000%`–`100%` counter + 18-card tilted 3D circular assembly unfolding into the sunlit sky panorama with continuous live muted playback inside every revolving card.
- **Public Read-Only `ALL REELS` Pop-Up**: Category-filtered pop-up modal (`Promotional Ads`, `Reels & Shorts`, `Motion Graphics`, `Branded Content`, `Cinematic Edit`) with editorial cover pages and full-screen modal playback.
- **Secret Studio Settings (Footer → `Settings`)**:
  - Protected by server-side PBKDF2-HMAC-SHA256 authentication (`priyanshusahani050@gmail.com`, initial PIN `2801`).
  - **Reels Manager**: Upload new reels (with optional cover photo or auto-captured video frame), edit/update existing reels or swap covers/videos, toggle Home 3D ring featuring, or delete reels.
  - **Contact Inbox**: View and manage inquiries submitted via the `CONTACT ME` form.
  - **Reset Password**: Change the PIN/password to any custom PIN or password directly inside Settings.
- **Light / Dark Mode Toggle**: Small floating button at bottom-left (defaults to Light Mode, persists choice in `localStorage`).
- **Background Music Toggle**: Tiny floating speaker icon below the top-right navbar (muted/paused initially, `18%` ambient volume, continuous loop, auto-ducks during modal reel playback).

## Running Locally

### Option 1: Windows One-Click
Double-click `start_portfolio.bat`.

### Option 2: Terminal
```bash
python server.py --port 8080
```
Then open `http://127.0.0.1:8080` in your browser.
