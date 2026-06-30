import * as pulumi from "@pulumi/pulumi";
import * as gcp from "@pulumi/gcp";
import * as fs from "fs";

const cfg = new pulumi.Config();
const model = cfg.get("model") ?? "qwen2.5:14b";
const allowSsh = cfg.getBoolean("allowSsh") ?? false;
const project = cfg.get("project");
const zone = cfg.get("zone") ?? "us-central1-a";

// Inject the model name into cloud-init at deploy time (a file read, not a shell-out).
const userData = fs.readFileSync("cloud-init.yaml", "utf8").replace(/__MODEL__/g, model);

// Latest Ubuntu 24.04 LTS amd64 image.
const ubuntu = gcp.compute.getImage({
    family: "ubuntu-2404-lts-amd64",
    project: "ubuntu-os-cloud",
});

// Network tag binds the firewall rule to this instance.
const networkTag = "ollama";

const firewall = new gcp.compute.Firewall("ollama-fw", {
    network: "default",
    project: project,
    // Inbound to Ollama from anywhere; restrict this CIDR for production.
    allows: allowSsh
        ? [{ protocol: "tcp", ports: ["11434"] }, { protocol: "tcp", ports: ["22"] }]
        : [{ protocol: "tcp", ports: ["11434"] }],
    sourceRanges: ["0.0.0.0/0"],
    targetTags: [networkTag],
});

const instance = new gcp.compute.Instance("ollama", {
    machineType: "n1-standard-4",
    zone: zone,
    project: project,
    tags: [networkTag],
    bootDisk: {
        initializeParams: {
            image: ubuntu.then(i => i.selfLink),
            size: 40,
        },
    },
    guestAccelerators: [{
        type: "nvidia-tesla-t4",
        count: 1,
    }],
    // GPUs cannot live-migrate, so host maintenance must terminate (and restart) the VM.
    scheduling: {
        onHostMaintenance: "TERMINATE",
        automaticRestart: true,
    },
    networkInterfaces: [{
        network: "default",
        accessConfigs: [{}], // an empty config requests an ephemeral public IP
    }],
    metadata: {
        "user-data": userData, // Ubuntu cloud-init reads this key, not startup-script
    },
}, {
    dependsOn: firewall,
});

export const publicIp = instance.networkInterfaces.apply(nics => nics[0].accessConfigs![0].natIp);
export const ollamaEndpoint = pulumi.interpolate`http://${publicIp}:11434`;
export const generateEndpoint = pulumi.interpolate`http://${publicIp}:11434/api/generate`;
export const tagsEndpoint = pulumi.interpolate`http://${publicIp}:11434/api/tags`;
