# frozen_string_literal: true

module ProjectAclEnforcement
  extend ActiveSupport::Concern

  private

    def authorize_project_access!(project, write: false, manage_acl: false)
      return true if project.nil?

      unless user_signed_in?
        render_project_acl_denied!(status: :unauthorized, message: "Sign in to interact with this project.")
        return false
      end

      allowed =
        if manage_acl
          project.can_manage_acl?(current_user)
        elsif write
          project.can_edit?(current_user)
        else
          project.collaborator?(current_user)
        end

      return true if allowed

      message =
        if !project.collaborator?(current_user)
          "Access denied: @#{current_user.username} is not in this project's collaborator ACL."
        elsif manage_acl
          "Access denied: only the project owner can manage the collaborator ACL."
        else
          "Read-only access: your #{project.collaborator_role_for(current_user)} role cannot modify this project."
        end

      render_project_acl_denied!(status: :forbidden, message: message)
      false
    end

    def render_project_acl_denied!(status:, message:)
      respond_to do |format|
        format.json { render json: { ok: false, error: message, code: "project_acl_denied" }, status: status }
        format.turbo_stream { head status }
        format.html { render plain: message, status: status }
      end
    end
end
