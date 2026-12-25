# Which graphics card does the heavy work

Most videos need **no** strong graphics card. Voices, images and clips are made on the provider's computers, and
ffmpeg, Remotion and HyperFrames run on a normal laptop. Prices and versions here were read on 2026-12-25.

You need a strong card (GPU) for three jobs:

1. **Rendering a 3D set in Blender.** We build the rooms once in 3D and photograph every shot from the same model, so
   the table, door and windows cannot move between shots ([why and how](blockout-set-route.md)). Still pictures are
   quick. Minutes of moving camera are slow on a laptop.
2. **Running a video model yourself** instead of paying per clip.
3. **Batches of helpers:** cutting people out of pictures, transcribing hours of sound, enlarging a whole film.

## Try them in this order

| | Best for | Money | Watch out |
|---|---|---|---|
| **1. Your own gaming PC** (NVIDIA RTX) | Blender, open video models that fit its memory | electricity | the PC must stay awake |
| **2. A Mac with Apple Silicon** | Blender (Metal), stills, tests | electricity | many video models need NVIDIA |
| **3. A paid API per clip** | a few clips with the best models | per second of video | see `providers/providers.json` |
| **4. Google Colab** | a short batch in a notebook | prepaid compute units | the card you want is not guaranteed; sessions end |
| **5. A rented machine** (Runpod, Vast.ai) | one long batch, or a card with more memory than yours | per second while it exists | **it costs money until you delete it** |

Measure before renting: render **three frames** (start, middle, end) on your own machine, take the average time and
multiply by the number of frames. If it finishes overnight, you do not need to rent.

## Your own gaming PC

**What have you got?** On Windows or Linux, run `nvidia-smi`. It shows the card, its memory (VRAM) and the driver.
Memory decides what fits:

| Card memory | Fits, according to the makers |
|---|---|
| 8 GB | Blender; transcription (faster-whisper large-v2 used 4.5 GB); Wan 2.2 5B only through ComfyUI, which moves parts to normal memory |
| 14 to 16 GB | the above; HunyuanVideo 1.5 with offloading; Kandinsky 6.0 Lite (published timings on a 16 GB card) |
| 24 GB | Wan 2.2 5B as its makers recommend (5 seconds at 1280x704) |
| 32 GB | LTX-2.5 (its stated minimum) |
| 80 GB | Wan 2.2 14B with its official command: rent for this |

Also check the disk: model files take tens of gigabytes.

**Check the licence before the download.** "Open" does not mean allowed for you:

- Wan 2.2: Apache 2.0. Kandinsky 6.0: MIT.
- LTX-2.x: a company with 10 million USD yearly revenue or more needs a paid licence, and it may not be used for a competing product.
- HunyuanVideo 1.5: not licensed in the EU, the UK or South Korea, and that includes using the results there.
- MiniMax H3 downloaded weights: not licensed in the EU, the UK, South Korea or the USA. The paid MiniMax **API** is a separate offer
  with its own terms.

**Let the agent use the PC.** The simplest way is to run the agent on that PC. If the agent runs on another computer in
the house, turn on Windows' own SSH server, in PowerShell as administrator:

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Start-Service sshd
Set-Service -Name sshd -StartupType Automatic
```

For an administrator account the public key goes in `C:\ProgramData\ssh\administrators_authorized_keys`, and only
Administrators and SYSTEM may have access to that file. Use a key, not a password. **Do not open port 22 on your internet router.** Turn
off sleep for the length of the render.

- **Blender: install it in Windows itself**, not in WSL. The fastest mode (OptiX) is not supported in WSL.
- **Video models: use WSL 2** for projects written for Linux. Install the NVIDIA driver in Windows only, never a second one inside WSL.

**Electricity**, roughly: `watts / 1000 x hours x your price per kWh`. An RTX 4090 may draw 450 W, so ten hours is about
4.5 kWh for the card alone. Record it if you like: `cost.mjs power` ([costs](costs.md)).

## The Blender command, the same everywhere

```bash
blender -b set.blend -E CYCLES -o //render/frame_#### -F PNG -s 1 -e 120 -a -- --cycles-device OPTIX
```

`OPTIX` for NVIDIA RTX (driver 575 or newer for Blender 5.2), `METAL` for a Mac, `HIP` for AMD, `ONEAPI` for Intel. The
order counts: `-a` comes last, then `--`, then the device.

- Render **picture files, not a video**. If it stops at frame 80, start again with `-s 81`.
- Use the same Blender version on every machine, or the light may change.
- Pack textures into the file first (File > External Data > Pack Resources), or they will be missing elsewhere.

## Renting a machine

A few Runpod prices per hour (Secure Cloud): RTX A5000 24 GB 0.27 USD, A40 48 GB 0.59, RTX 4090 24 GB 0.89, RTX 5090 32 GB 1.39,
A100 80 GB 2.09, H100 80 GB 2.89. Vast.ai is a marketplace and often cheaper: a 4090 was listed from 0.30 USD.

**The agent never rents without a yes from the person.** The question names the card, the price per hour, the expected
time, the highest total and what happens at the end. Then:

1. **Before.** Test three frames at home first. Buy a small credit and leave automatic top-up off, so the credit is
   the limit. Write down the balance, and open the rental in the cost file:
   ```bash
   node scripts/cost.mjs balance --project P --provider runpod --value 10 --unit usd
   node scripts/cost.mjs rental  --project P --start --id POD_ID --provider runpod --rate 0.89
   ```
2. **During.** Send only the files this job needs: no keys, no private photos that are not in the shot. Copy finished
   frames back **while it runs**, not at the end.
3. **After.** Count the frames at home and open the first, middle and last. Only then **delete** the machine:
   ```bash
   runpodctl pod delete POD_ID
   runpodctl pod list          # it must no longer be in the list
   ```
4. **Read the bill**, do not calculate it: `runpodctl billing pods`, then
   `node scripts/cost.mjs rental --project P --stop --id POD_ID --usd <amount on the bill>`.

**If the job fails or the session is interrupted,** do the same at once: copy what was finished, delete the machine, check the list. The
first thing to do in the next session is `runpodctl pod list`. If the job used a **network volume**, delete that too when its
files are home, and only then close the rental in the cost file.

**Stopping is not deleting.** A stopped Runpod machine still charges for its disk (0.20 USD per GB per month), and a
network volume keeps charging after the machine is gone. On Vast.ai storage is charged until you *destroy* the
machine. Deleting destroys the files, so copy them first. A `stopAt` time only stops the machine; it does not delete it.

`cost.mjs report` keeps saying that a rental is open until you close it, so a forgotten machine is seen.

## Google Colab

A notebook in the browser. Paid use takes compute units, bought in advance or included in some Google plans. They are
**not free**: record how many the job used (`colab usage` shows the balance). Which card you get is not guaranteed and
free sessions last 12 hours at most, so save every frame to storage as it is made.
