import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";
import * as fs from "fs";

const cfg = new pulumi.Config();
const model = cfg.get("model") ?? "qwen2.5:14b";
const allowSsh = cfg.getBoolean("allowSsh") ?? false;
const region = (cfg.get("region") ?? "us-east-1") as aws.Region;

// Inject the model name into cloud-init at deploy time (a file read, not a shell-out).
const userData = fs.readFileSync("cloud-init.yaml", "utf8").replace(/__MODEL__/g, model);

// Region comes from config; credentials arrive ambiently from pulumi-idp/auth.
const provider = new aws.Provider("aws", { region });

// Most recent Ubuntu 24.04 LTS (amd64, hvm, gp3) published by Canonical.
const ubuntu = aws.ec2.getAmi({
    mostRecent: true,
    owners: ["099720109477"],
    filters: [
        { name: "name", values: ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"] },
        { name: "virtualization-type", values: ["hvm"] },
    ],
}, { provider });

const ingress: aws.types.input.ec2.SecurityGroupIngress[] = [{
    description: "Ollama HTTP API. NOTE: restrict cidrBlocks to your own range in production.",
    fromPort: 11434,
    toPort: 11434,
    protocol: "tcp",
    cidrBlocks: ["0.0.0.0/0"],
}];

if (allowSsh) {
    ingress.push({
        description: "SSH",
        fromPort: 22,
        toPort: 22,
        protocol: "tcp",
        cidrBlocks: ["0.0.0.0/0"],
    });
}

const sg = new aws.ec2.SecurityGroup("ollama", {
    description: "Ollama inferencing access",
    ingress,
    egress: [{
        description: "Allow all outbound",
        fromPort: 0,
        toPort: 0,
        protocol: "-1",
        cidrBlocks: ["0.0.0.0/0"],
    }],
}, {
    provider,
});

const server = new aws.ec2.Instance("ollama", {
    ami: ubuntu.then(a => a.id),
    instanceType: "g4dn.xlarge", // 1x NVIDIA T4
    vpcSecurityGroupIds: [sg.id],
    associatePublicIpAddress: true,
    userData, // plain text; the AWS provider base64-encodes it for you
    rootBlockDevice: {
        volumeSize: 40,
        volumeType: "gp3",
    },
    tags: { Name: "ollama" },
}, {
    provider,
});

export const publicIp = server.publicIp;
export const ollamaEndpoint = pulumi.interpolate`http://${publicIp}:11434`;
export const generateEndpoint = pulumi.interpolate`http://${publicIp}:11434/api/generate`;
export const tagsEndpoint = pulumi.interpolate`http://${publicIp}:11434/api/tags`;
