# Fully Automated AI Inference on AWS, Azure, and Google Cloud with Pulumi

Companion code for the Pulumi blog post [Fully Automated AI Inference on AWS, Azure, and Google Cloud with Pulumi](https://www.pulumi.com/blog/fully-automated-ai-inference-aws-azure-gcp-pulumi/).

One program shape, three clouds. Each project stands up a GPU virtual machine that installs its own NVIDIA driver, runs [Ollama](https://ollama.com/), and pulls a model, with no manual steps after `pulumi up`. The cloud credentials come from a Pulumi ESC environment that does an OIDC login, so no static key lives anywhere, and no `null_resource`-style shell loop sits around waiting for the box to come up.

## What it deploys

A GPU VM (Ubuntu 24.04, NVIDIA T4), a firewall that opens the Ollama port, and a cloud-init script that turns the bare box into a running inference server. Ollama serves the model over an HTTP API on port `11434` and keeps it resident in GPU memory between requests.

| Cloud | Instance | GPU |
|-------|----------|-----|
| AWS | `g4dn.xlarge` | 1× NVIDIA T4 |
| Azure | `Standard_NC4as_T4_v3` | 1× NVIDIA T4 |
| Google Cloud | `n1-standard-4` + `nvidia-tesla-t4` | 1× NVIDIA T4 |

## Layout

```text
aws/             Pulumi project for AWS
gcp/             Pulumi project for Google Cloud
azure/           Pulumi project for Azure
cloud-init.yaml  the shared bootstrap (identical to the copy in each project)
```

Each cloud is a self-contained Pulumi TypeScript project. The `cloud-init.yaml` is the same file in all three: it installs the GPU driver, reboots so the kernel loads it, then installs Ollama and pulls the model on the next boot.

## Prerequisites

- The [Pulumi CLI](https://www.pulumi.com/docs/install/) and a [Pulumi Cloud account](https://app.pulumi.com/signup) (ESC and OIDC live here)
- An account on the cloud you target, with an OIDC trust set up for Pulumi
- Enough GPU quota for one T4-class instance in your region; a fresh account often starts at zero, which is the most common reason a first deploy fails
- Node.js 18+

## Credentials

The stacks do not hold a cloud key. They import a Pulumi ESC environment that performs an OIDC login into the cloud and exports the provider's standard credentials. The blog post walks through the environment in detail; in short, you create one ESC environment with an `aws-login`, `azure-login`, or `gcp-login` block and reference it from each stack's `Pulumi.<stack>.yaml`:

```yaml
# Pulumi.aws.yaml
environment:
  - your-org/auth
```

Each cloud needs a one-time trust setup (an IAM OIDC role on AWS, a federated credential on Azure, a Workload Identity Pool on Google Cloud). After that, the environment is the only thing the stack references for credentials.

## Deploy

```bash
cd aws            # or gcp, or azure
npm install
pulumi stack init dev

# Point Pulumi.<stack>.yaml at your ESC environment and set the config keys, then:
pulumi up
```

The slow part is the GPU box installing its driver, rebooting, and pulling the model. Give it roughly 10 to 15 minutes before the endpoint answers. When it finishes, the stack outputs the endpoints:

```bash
pulumi stack output ollamaEndpoint   # http://<public-ip>:11434
```

## Test

Check whether the model has finished pulling, then send it a prompt:

```bash
curl -s $(pulumi stack output tagsEndpoint) | grep -q "qwen2.5:14b" && echo ready

curl -s $(pulumi stack output generateEndpoint) -d '{
  "model": "qwen2.5:14b",
  "prompt": "Why is the sky blue?",
  "stream": false
}'
```

## Tear down

```bash
pulumi destroy
```

A GPU box bills by the hour, so destroy it when you are done. Standing it up again is one `pulumi up`.

## Notes

- The model defaults to `qwen2.5:14b`, which fits a 16 GB T4. Change the `model` config value to serve another model, and match the GPU to its memory footprint.
- Ollama is exposed over plain HTTP on a port open to the world by default. That is fine for a throwaway demo on a box you tear down the same day. For anything that outlives the afternoon, scope the firewall to your own CIDR, front Ollama with TLS, or keep the box off the public internet entirely.
- The `azure/` project generates a throwaway admin password with `random.RandomPassword` because Azure requires an admin credential on a Linux VM even when you never sign in. It stays a Pulumi secret and is never exported.

## License

Apache-2.0.
