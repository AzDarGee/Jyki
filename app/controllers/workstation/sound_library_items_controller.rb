# frozen_string_literal: true

module Workstation
  class SoundLibraryItemsController < ApplicationController
    before_action :authenticate_user!

    def create
      uploaded_files = extract_uploaded_files
      if uploaded_files.empty?
        return render_upload_response(
          created_items: [],
          errors: [ "Select at least one audio or MIDI file to upload." ],
          status: :unprocessable_content
        )
      end

      created_items = []
      errors = []

      uploaded_files.each do |uploaded_file|
        item = current_user.sound_library_items.new
        item.file.attach(uploaded_file)

        if item.save
          created_items << item
        else
          filename = uploaded_file.respond_to?(:original_filename) ? uploaded_file.original_filename : "File"
          errors << "#{filename}: #{item.errors.full_messages.to_sentence}"
        end
      end

      status = created_items.any? ? :ok : :unprocessable_content
      render_upload_response(created_items: created_items, errors: errors, status: status)
    end

    def destroy
      @item = current_user.sound_library_items.find_by(id: params[:id])
      return head :not_found unless @item

      @item.destroy!
      remaining_count = current_user.sound_library_items.count

      respond_to do |format|
        format.turbo_stream do
          streams = [
            turbo_stream.remove(ActionView::RecordIdentifier.dom_id(@item)),
            turbo_stream.update("sound_browser_my_samples_count", remaining_count.to_s),
            turbo_stream.update(
              "sound_browser_upload_status",
              partial: "workstation/sound_browser_upload_status",
              locals: { notice_message: "Removed #{@item.title}.", error_messages: [] }
            )
          ]

          if remaining_count.zero?
            streams << turbo_stream.replace(
              "sound_browser_empty_state",
              partial: "workstation/sound_browser_empty_state",
              locals: { hidden: false }
            )
          end

          render turbo_stream: streams
        end
        format.html { redirect_to root_path }
      end
    end

    private

      def extract_uploaded_files
        return [] if params[:sound_library_item].blank?

        permitted = params.expect(sound_library_item: [ files: [] ])
        Array(permitted[:files]).reject(&:blank?)
      end

      def render_upload_response(created_items:, errors:, status:)
        total_count = current_user.sound_library_items.count
        notice_message =
          if created_items.any?
            "Uploaded #{created_items.size} #{'file'.pluralize(created_items.size)} to My Samples."
          end

        respond_to do |format|
          format.turbo_stream do
            streams = []

            created_items.each do |item|
              streams << turbo_stream.prepend(
                "sound_browser_user_items",
                partial: "workstation/sound_library_item_card",
                locals: { item: item, visible: true }
              )
            end

            if created_items.any?
              streams << turbo_stream.replace(
                "sound_browser_empty_state",
                partial: "workstation/sound_browser_empty_state",
                locals: { hidden: true }
              )
            end

            streams << turbo_stream.update("sound_browser_my_samples_count", total_count.to_s)
            streams << turbo_stream.update(
              "sound_browser_upload_status",
              partial: "workstation/sound_browser_upload_status",
              locals: { notice_message: notice_message, error_messages: errors }
            )

            render turbo_stream: streams, status: status
          end
          format.html { redirect_to root_path }
        end
      end
  end
end
