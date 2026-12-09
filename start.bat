@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
if not exist public\models\f18c\f18c-exterior.glb call npm run fetch:f18c:runtime
call npm run dev
