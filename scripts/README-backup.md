# Frontend backup & restore (GitHub)

## One-time setup

1. Create a new repository on GitHub (e.g. `cls-frontend-backup`). Do **not** add a README or .gitignore.
2. In the project root (Computer Laboratory Supervision), add the remote and make the first backup:

   ```powershell
   cd "C:\Users\ROEN\Downloads\Computer Laboratory Supervision"
   git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
   .\scripts\backup-frontend.ps1 -Push
   ```

## When things are messed — restore frontend

From the project root, run:

```powershell
.\scripts\restore-frontend.ps1
```

This fetches from GitHub and overwrites only the frontend files (HTML, CSS, `assets/`) with the last backed-up version.

## Save a new backup

From the project root:

```powershell
.\scripts\backup-frontend.ps1        # commit only
.\scripts\backup-frontend.ps1 -Push # commit and push to GitHub
```

Frontend files included: `login.html`, `student.html`, `teacher-dashboard.html`, `teacher-view.html`, `agreement.html`, `styles.css`, `assets/`.
