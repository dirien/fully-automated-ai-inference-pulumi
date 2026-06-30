import * as pulumi from "@pulumi/pulumi";
import * as resources from "@pulumi/azure-native/resources";
import * as network from "@pulumi/azure-native/network";
import * as compute from "@pulumi/azure-native/compute";
import * as random from "@pulumi/random";
import * as fs from "fs";

const cfg = new pulumi.Config();
const model = cfg.get("model") ?? "qwen2.5:14b";
const allowSsh = cfg.getBoolean("allowSsh") ?? false;
const location = cfg.get("location") ?? "eastus";

// Inject the model name into cloud-init at deploy time (a file read, not a shell-out).
const userData = fs.readFileSync("cloud-init.yaml", "utf8").replace(/__MODEL__/g, model);

const resourceGroup = new resources.ResourceGroup("ollama-rg", {
    location,
});

const vnet = new network.VirtualNetwork("ollama-vnet", {
    resourceGroupName: resourceGroup.name,
    addressSpace: { addressPrefixes: ["10.0.0.0/16"] },
});

const subnet = new network.Subnet("ollama-subnet", {
    resourceGroupName: resourceGroup.name,
    virtualNetworkName: vnet.name,
    addressPrefix: "10.0.1.0/24",
});

// Standard SKU public IPs use static allocation.
const publicIpAddress = new network.PublicIPAddress("ollama-pip", {
    resourceGroupName: resourceGroup.name,
    sku: { name: network.PublicIPAddressSkuName.Standard },
    publicIPAllocationMethod: network.IPAllocationMethod.Static,
});

// Azure permits all outbound by default, so only inbound rules are needed.
const nsg = new network.NetworkSecurityGroup("ollama-nsg", {
    resourceGroupName: resourceGroup.name,
    securityRules: [
        {
            name: "allow-ollama",
            priority: 1000,
            direction: network.SecurityRuleDirection.Inbound,
            access: network.SecurityRuleAccess.Allow,
            protocol: network.SecurityRuleProtocol.Tcp,
            sourcePortRange: "*",
            destinationPortRange: "11434",
            sourceAddressPrefix: "0.0.0.0/0", // prod: restrict to your client CIDR
            destinationAddressPrefix: "*",
        },
        ...(allowSsh ? [{
            name: "allow-ssh",
            priority: 1001,
            direction: network.SecurityRuleDirection.Inbound,
            access: network.SecurityRuleAccess.Allow,
            protocol: network.SecurityRuleProtocol.Tcp,
            sourcePortRange: "*",
            destinationPortRange: "22",
            sourceAddressPrefix: "0.0.0.0/0",
            destinationAddressPrefix: "*",
        }] : []),
    ],
});

const nic = new network.NetworkInterface("ollama-nic", {
    resourceGroupName: resourceGroup.name,
    networkSecurityGroup: { id: nsg.id },
    ipConfigurations: [{
        name: "ipconfig1",
        subnet: { id: subnet.id },
        publicIPAddress: { id: publicIpAddress.id },
        privateIPAllocationMethod: network.IPAllocationMethod.Dynamic,
        primary: true,
    }],
});

// Azure requires an admin credential even though we never log in. Generate one
// instead of hard-coding it; it stays a Pulumi secret and is never exported.
const adminPassword = new random.RandomPassword("ollama-admin-password", {
    length: 24,
    special: true,
    overrideSpecial: "!#$%*",
    minLower: 1,
    minUpper: 1,
    minNumeric: 1,
    minSpecial: 1, // Azure requires 3 of 4 character classes
});

const vm = new compute.VirtualMachine("ollama-vm", {
    resourceGroupName: resourceGroup.name,
    hardwareProfile: { vmSize: "Standard_NC4as_T4_v3" }, // 1x NVIDIA T4
    networkProfile: {
        networkInterfaces: [{ id: nic.id, primary: true }],
    },
    osProfile: {
        computerName: "ollama",
        adminUsername: "azureuser",
        adminPassword: adminPassword.result,
        customData: Buffer.from(userData).toString("base64"), // Azure wants base64
        linuxConfiguration: {
            disablePasswordAuthentication: false,
        },
    },
    storageProfile: {
        imageReference: {
            publisher: "Canonical",
            offer: "ubuntu-24_04-lts",
            sku: "server", // Gen2; NC4as_T4_v3 is a Gen2 size
            version: "latest",
        },
        osDisk: {
            name: "ollama-osdisk",
            createOption: "FromImage",
            diskSizeGB: 40,
            managedDisk: { storageAccountType: "StandardSSD_LRS" },
        },
    },
});

// A Standard/Static public IP is reserved at creation, so its address is known
// once the resource exists; no separate lookup needed.
export const publicIp = publicIpAddress.ipAddress.apply(ip => ip!);
export const ollamaEndpoint = pulumi.interpolate`http://${publicIp}:11434`;
export const generateEndpoint = pulumi.interpolate`http://${publicIp}:11434/api/generate`;
export const tagsEndpoint = pulumi.interpolate`http://${publicIp}:11434/api/tags`;
