#!/bin/sh
# Pixel Bloom Books - run on this computer.
# The three CEO lines are only used the very first time, to create your CEO account.
# Change the password below before the first start, then change it again inside the app.
export CEO_NAME="Gilbert Allotey"
export CEO_USERNAME="gilbert"
export CEO_PASSWORD="change-this-password"
export PORT=3000
cd "$(dirname "$0")"
node --disable-warning=ExperimentalWarning server.js
