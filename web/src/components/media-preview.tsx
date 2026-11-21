interface MediaPreviewProps {
  type: 'image' | 'video' | 'audio' | 'file'
  src: string
  label: string
  onError: () => void
  className?: string
}

// Shared playback for task artifacts and playground generation results.
export function MediaPreview(props: MediaPreviewProps) {
  if (props.type === 'image') {
    return (
      <img
        src={props.src}
        alt={props.label}
        loading='lazy'
        className={
          props.className || 'max-h-[60vh] w-full rounded-md object-contain'
        }
        onError={props.onError}
      />
    )
  }
  if (props.type === 'video') {
    return (
      <video
        aria-label={props.label}
        src={props.src}
        controls
        preload='metadata'
        className={props.className || 'max-h-[60vh] w-full rounded-md bg-black'}
        onError={props.onError}
      />
    )
  }
  if (props.type === 'audio') {
    return (
      <audio
        aria-label={props.label}
        src={props.src}
        controls
        preload='none'
        className='w-full'
        onError={props.onError}
      />
    )
  }
  return null
}
