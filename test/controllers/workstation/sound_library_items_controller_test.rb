# frozen_string_literal: true

require "test_helper"

class Workstation::SoundLibraryItemsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  self.fixture_table_names = []

  setup do
    @producer = User.create!(
      username: "producer_one",
      email: "producer_one@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )

    @other_producer = User.create!(
      username: "producer_two",
      email: "producer_two@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
  end

  test "requires authentication to upload sound library files" do
    wav = uploaded_temp_file("kick.wav", "audio/wav", "RIFF\x00\x00\x00\x00WAVEfmt ")

    assert_no_difference -> { SoundLibraryItem.count } do
      post workstation_sound_library_items_url,
           params: { sound_library_item: { files: [ wav ] } },
           as: :turbo_stream
    end

    assert_includes [ 302, 401, 422 ], response.status
  end

  test "uploads multiple audio and midi files linked to the signed-in user via turbo stream" do
    sign_in @producer

    wav = uploaded_temp_file("sub_808.wav", "audio/wav", "RIFF\x00\x00\x00\x00WAVEfmt ")
    mp3 = uploaded_temp_file("vocal_chop.mp3", "audio/mpeg", "ID3\x03\x00\x00\x00\x00\x00\x00")
    mid = uploaded_temp_file("raga_lead.mid", "audio/midi", "MThd\x00\x00\x00\x06\x00\x01\x00\x01\x01\xe0")

    assert_difference -> { @producer.sound_library_items.count }, 3 do
      post workstation_sound_library_items_url,
           params: { sound_library_item: { files: [ wav, mp3, mid ] } },
           as: :turbo_stream
    end

    assert_response :success
    assert_match(/turbo-stream/, response.media_type)
    assert_includes response.body, "sub_808.wav"
    assert_includes response.body, "vocal_chop.mp3"
    assert_includes response.body, "raga_lead.mid"
    assert_includes response.body, "/rails/active_storage/blobs/"

    uploaded = @producer.sound_library_items.order(:id)
    assert_equal [ "audio", "audio", "midi" ], uploaded.pluck(:kind)
    assert uploaded.all? { |item| item.file.attached? }
    assert_equal 0, @other_producer.sound_library_items.count
  end

  test "rejects unsupported files and returns unprocessable_content when no valid files are uploaded" do
    sign_in @producer

    bad_file = uploaded_temp_file("readme.txt", "text/plain", "hello world")

    assert_no_difference -> { SoundLibraryItem.count } do
      post workstation_sound_library_items_url,
           params: { sound_library_item: { files: [ bad_file ] } },
           as: :turbo_stream
    end

    assert_response :unprocessable_content
    assert_includes response.body, "readme.txt"
  end

  test "scopes sound browser files strictly to the signed-in user" do
    producer_item = @producer.sound_library_items.new
    producer_item.file.attach(io: StringIO.new("RIFFWAVE"), filename: "my_own_loop.wav", content_type: "audio/wav")
    producer_item.save!

    other_item = @other_producer.sound_library_items.new
    other_item.file.attach(io: StringIO.new("MThd"), filename: "secret_other_user.mid", content_type: "audio/midi")
    other_item.save!

    sign_in @producer
    get workstation_url
    assert_response :success

    assert_select "[data-zone='sound-browser'] input[type='file'][multiple]"
    assert_select "[data-zone='sound-browser'] #sound_library_item_#{producer_item.id}", /my_own_loop\.wav/
    assert_select "[data-zone='sound-browser'] #sound_library_item_#{producer_item.id} a[href*='/rails/active_storage/blobs/']"
    assert_select "[data-zone='sound-browser'] #sound_library_item_#{other_item.id}", count: 0
  end

  test "allows owner to delete their sound library item and prevents deleting another user's item" do
    producer_item = @producer.sound_library_items.new
    producer_item.file.attach(io: StringIO.new("RIFFWAVE"), filename: "deletable.wav", content_type: "audio/wav")
    producer_item.save!

    other_item = @other_producer.sound_library_items.new
    other_item.file.attach(io: StringIO.new("MThd"), filename: "protected.mid", content_type: "audio/midi")
    other_item.save!

    sign_in @producer

    assert_no_difference -> { SoundLibraryItem.count } do
      delete workstation_sound_library_item_url(other_item), as: :turbo_stream
    end
    assert_response :not_found

    assert_difference -> { @producer.sound_library_items.count }, -1 do
      delete workstation_sound_library_item_url(producer_item), as: :turbo_stream
    end
    assert_response :success
    assert_includes response.body, "sound_library_item_#{producer_item.id}"
  end

  private

    def uploaded_temp_file(filename, content_type, content)
      file = Tempfile.new([ File.basename(filename, ".*"), File.extname(filename) ])
      file.binmode
      file.write(content)
      file.rewind
      Rack::Test::UploadedFile.new(file.path, content_type, true, original_filename: filename)
    end
end
