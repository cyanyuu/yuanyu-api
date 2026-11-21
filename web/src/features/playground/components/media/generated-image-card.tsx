import { Download, Maximize2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { MediaPreview } from '@/components/media-preview'
import { Button } from '@/components/ui/button'
import { handleServerError } from '@/lib/handle-server-error'

import type { GeneratedImage } from '../../lib/media'

interface GeneratedImageCardProps {
  image: GeneratedImage
  filename: string
  onError: () => void
}

export function GeneratedImageCard(props: GeneratedImageCardProps) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState(false)
  const [downloading, setDownloading] = useState(false)

  const download = async () => {
    if (downloading) return
    setDownloading(true)
    try {
      // Fetch external media without dashboard credentials or authorization headers.
      const response = await fetch(props.image.src, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      })
      if (!response.ok) {
        throw new Error(`${t('Download')}: HTTP ${response.status}`)
      }
      const blob = await response.blob()
      const extensions: Record<string, string> = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/webp': 'webp',
        'image/gif': 'gif',
        'image/avif': 'avif',
        'image/svg+xml': 'svg',
      }
      const extension = extensions[blob.type.split(';')[0]] || 'png'
      const objectUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = `${props.filename}.${extension}`
      document.body.append(link)
      link.click()
      link.remove()
      // Give the browser time to consume the download before releasing the blob.
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    } catch (cause) {
      handleServerError(cause)
    } finally {
      setDownloading(false)
    }
  }

  return (
    <figure className='bg-background min-w-0 overflow-hidden rounded-xl border'>
      <div className='bg-muted/30 flex min-h-48 items-center justify-center p-3 sm:p-5'>
        <MediaPreview
          type='image'
          src={props.image.src}
          label={t('Image')}
          className='mx-auto h-auto max-h-[56vh] w-auto max-w-full rounded-md object-contain'
          onError={props.onError}
        />
      </div>
      <div className='flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2.5'>
        <span className='text-muted-foreground text-xs'>{t('Completed')}</span>
        <div className='flex items-center gap-2'>
          <Button size='sm' variant='ghost' onClick={() => setPreview(true)}>
            <Maximize2 className='size-4' />
            {t('Preview')}
          </Button>
          <Button
            size='sm'
            variant='outline'
            disabled={downloading}
            onClick={() => void download()}
          >
            <Download className='size-4' />
            {downloading ? t('Loading...') : t('Download')}
          </Button>
        </div>
      </div>
      {props.image.prompt && (
        <details className='border-t px-3 py-2.5'>
          <summary className='text-muted-foreground cursor-pointer text-xs'>
            {t('Prompt')}
          </summary>
          <div className='mt-3 flex items-start gap-2'>
            <p className='text-muted-foreground max-h-40 min-w-0 flex-1 overflow-y-auto text-sm break-words whitespace-pre-wrap'>
              {props.image.prompt}
            </p>
            <CopyButton value={props.image.prompt} />
          </div>
        </details>
      )}
      <Dialog
        open={preview}
        onOpenChange={setPreview}
        title={t('Preview')}
        contentClassName='sm:max-w-[min(1100px,94vw)]'
        footer={
          <>
            <Button
              variant='outline'
              nativeButton={false}
              render={
                <a
                  href={props.image.src}
                  target='_blank'
                  rel='noopener noreferrer'
                />
              }
            >
              {t('Preview')}
            </Button>
            <Button disabled={downloading} onClick={() => void download()}>
              <Download className='size-4' />
              {t('Download')}
            </Button>
          </>
        }
      >
        <MediaPreview
          type='image'
          src={props.image.src}
          label={t('Image')}
          className='mx-auto h-auto max-h-[75vh] w-auto max-w-full object-contain'
          onError={props.onError}
        />
      </Dialog>
    </figure>
  )
}
