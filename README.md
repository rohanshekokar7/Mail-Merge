# Mail Merge Portal — Entrepreneurship Cell, IIT Kharagpur

A Gmail-style Mail Merge and email outreach workspace built for **Entrepreneurship Cell, IIT Kharagpur**. Upload a CSV of recipients, review the formatted contact table alongside a full-screen rich-text draft composer, attach custom signatures (with images and links), and send personalized emails over **SMTP** with **IMAP** reply detection.

## Features

- **Gmail-Style Workspace**: Clean light-mode interface with fixed sidebar navigation, top search bar, and user profile menu (**Profiles** & **Logout**).
- **Send Mails Workflow**:
  1. Click **Send Mails** in the sidebar.
  2. Upload a `.csv` file of recipients (drag-and-drop or file picker).
  3. Automatically opens a **full-screen split view** showing the formatted CSV recipient table on the left and the rich-text **Mail Draft** composer on the right.
- **Dynamic CSV Merge Variables**: Automatically detects CSV columns (e.g. `{{ name }}`, `{{ company_name }}`, `{{ poc }}`) as clickable pills to insert into the subject or body.
- **Gmail-Style Signatures**: Create, edit, and delete multiple signatures with **rich formatting, links, and embedded images** in **Settings → Signature**, set a default signature, or switch signatures per email from the compose bottom bar.
- **Per-User Identity Locking**: Each logged-in user sends and receives exclusively using their own registered email address.
- **Mail Folders & Tracking**: Filter by **Inbox**, **Starred Mails**, **Sent Mails**, **Drafts**, **Scheduled Mails**, **Spam**, and **Trash**, with open/click/reply tracking and analytics.
- **Admin Portal**: Create and manage workspace users and view system-wide outreach stats (`/admin`).

## Tech Stack

| Layer | Tech |
|-------|------|
| **Backend** | FastAPI · SQLAlchemy · SQLite · APScheduler · Jinja2 |
| **Frontend** | React · Vite · TypeScript · Tailwind CSS · TanStack Query |
| **Mail** | SMTP (sending via STARTTLS) + IMAP (reply detection) |

## Quick Start

### 1. Backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # optional: configure defaults
uvicorn app.main:app --reload --port 8000
```

### 2. Frontend

```bash
cd frontend
npm install
npm run dev                 # http://localhost:5173 (proxies /api to :8000)
```

For production builds, run `npm run build` inside `frontend/` to emit `frontend/dist`, which the FastAPI backend serves at `/`.

## Default Login & Gmail Setup

On first boot, the backend seeds a default administrator account:

- **Email**: `admin@mailmerge.com`
- **Password**: `admin123`

### Connecting a Real Gmail Account

1. Log in as Admin and open **Admin Portal** (`/admin`) to create a user account with your real `@gmail.com` or Google Workspace email.
2. Log out and sign in with that email account.
3. Generate a **16-character Google App Password** from your **Google Account → Security → 2-Step Verification → App passwords** (<https://myaccount.google.com/apppasswords>).
4. Go to **Settings → Email account**, enter your **Display sender name** and **Google App Password**, click **Save**, and click **Test connection** to verify both **SMTP** and **IMAP** show **Connected**.

## Optional Login Background Video

The login page supports an ambient background video at `frontend/public/login-background.mp4` (excluded from Git due to GitHub's 100 MB file size limit). Place your `.mp4` file at `frontend/public/login-background.mp4` if deploying from a fresh clone.
