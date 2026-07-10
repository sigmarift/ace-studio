# ACE Studio — Setup Guide (Windows)

This guide is for **complete beginners**. No coding needed. Follow the steps in order.
You do this **once**; after that, opening the app is a single double-click.

Total time: about 10 minutes (most of it is waiting for downloads).

---

## Step 1 — Install Python

Python is the free program ACE Studio runs on. You only install it once.

1. Open your web browser and go to: **https://www.python.org/downloads/**
2. Click the big yellow button that says **“Download Python 3.x.x”**.
3. When the file finishes downloading (bottom of your browser, or your **Downloads**
   folder), **double-click it** to start the installer.
4. **VERY IMPORTANT** — on the first installer screen, tick the box at the bottom that
   says **“Add python.exe to PATH”**. ✅ Don’t skip this.

   ![tick Add to PATH]  *(it’s the checkbox at the very bottom of the window)*

5. Then click **“Install Now”**.
6. Wait for it to finish, then click **“Close”**.

That’s Python installed. You never have to touch it again.

---

## Step 2 — Get the ACE Studio folder

1. If you received ACE Studio as a **.zip** file, **right-click it → “Extract All…” →
   “Extract”**. This creates a normal folder.
2. Open the folder until you can see a folder named **`studio`** and, inside it, a file
   called **`run.bat`**.

> Tip: keep the folder somewhere easy, like your **Desktop** or **Documents**.

---

## Step 3 — Start ACE Studio

1. Open the **`studio`** folder.
2. **Double-click `run.bat`**.
3. A black window opens and starts setting things up automatically. **Leave it open.**
   - The **first time only**, it downloads what it needs — this takes a few minutes.
     You’ll see lots of text scrolling; that’s normal.
4. When it’s ready, your web browser opens automatically to **ACE Studio**
   (at the address `http://127.0.0.1:8765`).

**That’s it — ACE Studio is running.**

---

## Every time after this

- To **start** the app: open the `studio` folder and **double-click `run.bat`**
  (it opens in seconds now — no more downloads).
- To **stop** the app: **close the black window**.
- Keep the black window open the whole time you’re using ACE Studio.

---

## If something goes wrong

- **The black window opens and closes instantly.**
  Python probably wasn’t added to PATH in Step 1. Re-run the Python installer, choose
  **“Modify”**, and make sure **“Add python.exe to PATH”** is ticked — or simply
  reinstall Python and tick that box. Then double-click `run.bat` again.

- **A Windows box asks for permission during setup.**
  Click **Yes** — it’s just installing what the app needs.

- **It says Python was installed, then asks you to run it again.**
  That’s expected the very first time. Just **close the window and double-click
  `run.bat` once more**.

- **The browser didn’t open on its own.**
  Open any browser and type this in the address bar: **http://127.0.0.1:8765**

- **It says the address is already in use / port 8765.**
  ACE Studio is already open in another black window. Close that one first, then
  double-click `run.bat` again.

---

Once the app is open, the next thing to do is **log in and add an AI key** in the
**Settings** tab — but that’s covered in the main README. This file is setup only.
