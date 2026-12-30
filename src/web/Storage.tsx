import {
  GiB,
  maxArchiveStorage,
  maxStorageGiB,
  maxAssetBytes,
  storageLabel,
  storageWarning,
} from '../domain/storage'
import type { Brand } from '../domain/types'
import type { Deployment } from '../server/deployment'
import { api, storageUsed, type ContentUsage } from './api'
import { ChevronDown } from './Icons'
import './storage.css'

type Props = {
  brand: Brand
  deployment?: Deployment
  contentUsage?: ContentUsage
}

const storageHosts = {
  convex: { name: 'Convex', check: 'Check free disk space on the Docker host that stores Convex data.' },
  docker: { name: 'Docker', check: 'Check the disk backing the Docker objects volume. Expand it if needed.' },
  render: {
    name: 'Render',
    check: 'Check the persistent disk on the brain-files service in Render. Expand it if needed.',
  },
  railway: {
    name: 'Railway',
    check: 'Check the files bucket in Railway and your project’s storage allowance.',
  },
  s3: {
    name: 'Object storage',
    check: 'Check the capacity and cost of your S3-compatible bucket with your provider.',
  },
}

function StorageHelp({
  host,
  brandId,
  limit,
}: {
  host: keyof typeof storageHosts
  brandId: string
  limit: number
}) {
  const { name, check } = storageHosts[host]
  const convex = host === 'convex'
  const max = convex ? maxStorageGiB : maxArchiveStorage / GiB
  return (
    <div className="storage-host">
      <small>{name} · Available space depends on your host.</small>
      {limit >= max * GiB ? (
        <small>This installation supports up to {storageLabel(max * GiB)} per brand.</small>
      ) : (
        <details>
          <summary>
            How to increase storage <ChevronDown size={15} />
          </summary>
          <small>For your server admin</small>
          <ol>
            <li>{check}</li>
            {convex ? (
              <li>
                Run this in the Brain folder. Replace <code>TOTAL_GIB</code> with a whole number above{' '}
                {limit / GiB}.
                <code className="storage-instruction">
                  bun run self-host:convex storage{' '}
                  {/^[a-zA-Z0-9_-]{1,128}$/.test(brandId) ? brandId : 'BRAND_ID'} TOTAL_GIB
                </code>
              </li>
            ) : (
              <li>
                Set <code>BRAIN_STORAGE_GIB</code>{' '}
                {host === 'docker' ? (
                  <>
                    in the project’s <code>.env</code> and reapply the same Compose files
                  </>
                ) : (
                  'in the web service environment and restart the app'
                )}
                . Use a whole number above {limit / GiB}, up to {max}. This sets the limit for each brand on
                the server.
              </li>
            )}
            <li>Refresh this page to verify the new limit.</li>
          </ol>
        </details>
      )}
    </div>
  )
}

export default function Storage({ contentUsage: usage, deployment, brand }: Props) {
  const limit = usage?.limit
  if (!usage || !limit) return <small>Brand storage usage unavailable.</small>
  const used = storageUsed(usage)
  const warning = storageWarning(used, limit)
  const selfHosted = deployment?.edition !== 'hosted'
  const amount = storageLabel(used) + ' of ' + storageLabel(limit) + (selfHosted ? ' quota' : '')
  const { documentBytes, documentLimit } = usage
  return (
    <div className="storage-usage">
      <div className="storage-line">
        <h3>Brand storage</h3>
        <span>{amount}</span>
      </div>
      <meter
        aria-label="Brand storage"
        min={0}
        max={limit}
        value={Math.min(used, limit)}
        aria-valuetext={amount}
        data-warning={warning}
      />
      {warning && (
        <small role="status">
          {warning === 'full' ? 'Storage is full. New uploads are paused.' : 'Storage is nearly full.'}
        </small>
      )}
      <small>
        Shared across Brain. Up to {storageLabel(Math.min(limit, maxAssetBytes))} per file.
        {!!usage.reserved && ' Includes ' + storageLabel(usage.reserved) + ' in pending uploads.'}
      </small>
      {documentLimit && (documentBytes ?? 0) >= documentLimit * 0.8 && (
        <small role="status">
          Brand text, history and file details must fit in a {documentLimit / 1_000_000} MB document.
        </small>
      )}
      {selfHosted && (
        <StorageHelp
          host={deployment?.candidate ? 'convex' : (usage.storageHost ?? 's3')}
          brandId={brand.id}
          limit={limit}
        />
      )}
    </div>
  )
}
