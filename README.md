# Prism

Prism is an ultra-fast, premium, and fully local photo library management tool built with Next.js. It brings desktop-class photo organization to your local browser without ever uploading a single file to the cloud.

## Features
- **Lightning Fast Scanning**: Scans hundreds of thousands of photos instantly using a custom high-performance file system worker.
- **Auto-Organization Engine**: Moves or copies files into beautiful timeline-based folder structures (e.g. `Year/Month/Day`).
- **Smart Duplicate Handling**: Custom rules (Rename, Skip, Overwrite) for handling filename collisions.
- **Dry Run Simulation**: Preview exactly what the Auto-Organization engine will do before it touches your files.
- **Batch Tagging & Renaming**: Easily embed EXIF/IPTC keywords into batches of files or quickly rename them.
- **No Cloud Required**: 100% local processing. 

---

## Installation & Setup

To run Prism on your own machine, you'll need [Node.js](https://nodejs.org/) installed (version 18 or higher is recommended) and [Git](https://git-scm.com/).

### 1. Clone the Code
Open your terminal (or command prompt) and run:
```bash
git clone https://github.com/your-username/Prism.git
cd Prism
```

### 2. Install Dependencies
Run the following command to download all the required packages:
```bash
npm install
```

### 3. Start the Application
You can start the app using the convenient launcher script (which checks dependencies and opens your browser automatically):
```bash
./run.sh
```
Or start the development server directly:
```bash
npm run dev
```

### 4. Open the App
Open your web browser and navigate to:
[http://localhost:3000](http://localhost:3000)

---

## Terms of Use & Attribution

This software is provided as Open Source under the **MIT License**. 

**What this means for you:**
- You are free to use, modify, distribute, and even sell this software.
- **Attribution is Required:** If you fork this repository, use this code in your own project, or distribute it, you **must** include the original copyright notice (crediting Abhishek Ghosh) and the license file in your project.
- **No Liability:** This software is provided "as is". The creator is not responsible for any data loss, file corruption, or damages that may occur from using this tool. Always ensure you have backups of your photos before running batch operations!

## License
Copyright (c) 2026 Abhishek Ghosh. 
This project is licensed under the [MIT License](LICENSE). See the LICENSE file for details.
