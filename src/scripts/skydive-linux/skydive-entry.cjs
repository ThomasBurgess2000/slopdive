"use strict";
// The host always loads its own bootstrap, which accepts only a verified
// helper release belonging to this exact shell.
const {join}=require("node:path");
const {entry}=require("./skydive-linux/worker-paths.cjs");
module.exports=require(join(entry(),"launch-host.cjs"));
