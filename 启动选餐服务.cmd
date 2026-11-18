@echo off
chcp 65001 >nul
cd /d "%~dp0"
set DEV_OTP=1
title 今晚吃啥 - 双人选餐服务
where py >nul 2>nul
if %errorlevel% equ 0 (
    py -3 server\main.py
) else (
    where python >nul 2>nul
    if errorlevel 1 (
        echo 请先安装 Python 3.10 或以上版本，再重新打开这个文件。
        echo 下载地址：https://www.python.org/downloads/
    ) else (
        python server\main.py
    )
)
pause
