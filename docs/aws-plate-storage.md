# Configure plate storage in your AWS account

Use this route to check an S3 bucket and a DynamoDB table before building an attachment service. **The check reads metadata only.** Your local application keeps its existing [database and workspace storage](database-choices.md). You can [run the example](getting-started.md) without AWS.

[Prepare storage](#prepare-storage) · [Configure the file](#configure-the-file) · [Check access](#check-access) · [Maintain or remove settings](#maintain-or-remove-settings) · [Review the upload design](aws-design-review.md)

![Choose a CLI profile, create a private settings file, validate it offline and match the caller account before checking S3 and DynamoDB.](images/aws/account-setup.svg)

## Prepare storage

From the clone root, use Node 22.15 or newer within 22.x. Install [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) for live checks. Use a trusted [named profile](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html) with short-lived credentials. Confirm the intended account and Region independently in the AWS console.

You can use existing resources in one account and Region. Choose a general purpose S3 bucket with all four bucket-level Block Public Access settings enabled and an active DynamoDB table with string partition key `pk` and string sort key `sk`.

**Starting empty?** Review the [optional CloudFormation template](https://github.com/driftframestudios/source-of-truth-systems/blob/6fe2f369e20eee36d34f7432ec3c406aad16ab04/cloud/plate-storage/storage.json) and confirm [S3](https://aws.amazon.com/s3/pricing/) and [DynamoDB](https://aws.amazon.com/dynamodb/pricing/) charges and credit eligibility. The table uses on-demand billing.

To [validate the template](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/validate-template.html) before deploying, use a profile with `cloudformation:ValidateTemplate` permission. From the clone root, substitute your profile and Region. This optional check sends the template to AWS and creates no resources.

```sh
aws cloudformation validate-template \
  --profile your-profile --region us-east-2 \
  --template-body file://cloud/plate-storage/storage.json
```

**Create the resources only if needed.** Use a deployment role authorized to create the stack, bucket and table.

1. In your chosen Region, open CloudFormation and choose **Create stack → With new resources**. Upload `cloud/plate-storage/storage.json`, name the stack and review both resources before submitting.
2. After `CREATE_COMPLETE`, find `BucketName` and `TableName` in **Outputs**. Use these names only in your private settings. The template creates an empty bucket and table. Both persist after stack deletion or replacement.

For the read-only storage check, give the profile `s3:GetBucketLocation` and `s3:GetBucketPublicAccessBlock` on that bucket and `dynamodb:DescribeTable` on that table. The check also calls [STS GetCallerIdentity](https://docs.aws.amazon.com/cli/latest/reference/sts/get-caller-identity.html). Keep deployment privileges separate.

## Configure the file

Run once from the repository root.

```sh
npm run aws:configure
```

Edit `~/.config/source-of-truth-systems/plate-storage.json` in a private editor. The command preserves an existing file. To keep settings for another environment, set `PLATE_STORAGE_CONFIG` to an absolute path outside this checkout before running any of these commands.

| Field | Enter as a JSON string |
| --- | --- |
| `provider` | Keep `aws`. |
| `profile` | The name of your local AWS CLI profile. Store credentials with the CLI. |
| `region` | The Region for both resources. Change the starter value `us-east-2` if needed. |
| `accountId` | The expected 12-digit account ID from your console, including any leading zeros. |
| `bucket` | The bucket name alone, without an S3 URI or object path. |
| `table` | The DynamoDB table name alone. |

Keep exactly these six fields. Use an ordinary private file. On POSIX systems the creator sets mode `0600`. If an editor broadens permissions, restore owner-only access before continuing.

## Check access

```sh
npm run aws:check -- --offline
npm run aws:check
```

The first command validates the local file. The second uses the selected profile and Region for read-only AWS CLI calls. A passing result confirms the account and storage metadata at check time. Upload rights, application permissions and file integrity each require their own evidence.

| Where it stops | What to check |
| --- | --- |
| Local validation | Check the selected file, its permissions and the six strings. Keep access keys and tokens out of the file. |
| AWS CLI or caller | Run `aws --version`. Renew the named session. Compare the intended account with [the caller identity](https://docs.aws.amazon.com/cli/latest/reference/sts/get-caller-identity.html) privately before proceeding. |
| Bucket location or access controls | Check the owner, Region and [bucket-level blocks](https://docs.aws.amazon.com/cli/latest/reference/s3api/get-public-access-block.html). Select an appropriate private bucket. |
| Table | Check the account, Region, [table status and key definitions](https://docs.aws.amazon.com/cli/latest/reference/dynamodb/describe-table.html). Choose a separate table if your application uses other keys. |

## Maintain or remove settings

Rerun both checks after a profile, Region, permission or resource change. Use separate files for separate accounts. To retire a configuration, remove only the file you created and unset `PLATE_STORAGE_CONFIG`. The application’s existing database settings stay in effect.

For a dedicated stack, record the resource names privately before deleting the stack. The template [retains the resources](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html). Review retained and replaced resources for costs. Delete only the disposable bucket and table you own after checking for data and dependencies. Keep shared resources with their owner.

[Database choices](database-choices.md) · [AWS design review](aws-design-review.md) · [Documentation](README.md)
