import { Repository } from '../../../models/repository'
import { IReviewComment } from '../../../models/review-comment'
import { PopupType } from '../../../models/popup'
import { Dispatcher } from '../../dispatcher'
import { IIdeFileViewerReview } from './ide-file-viewer'

/**
 * Connect the Gitybara view to the repository's comments and review dialog.
 */
export function getFileViewerReview(
  dispatcher: Dispatcher,
  repository: Repository,
  comments: ReadonlyArray<IReviewComment>
): IIdeFileViewerReview {
  return {
    comments,
    onAdd: comment => dispatcher.addReviewComment(repository, comment),
    onUpdate: (id, body) =>
      dispatcher.updateReviewComment(repository, id, body),
    onRemove: id => dispatcher.removeReviewComment(repository, id),
    onSend: () =>
      dispatcher.showPopup({ type: PopupType.SendReview, repository }),
  }
}
