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

  test "associates uploaded samples with the active project and targets that project folder in turbo stream and json" do
    project_a = Project.create!(user: @producer, name: "Raga Beats", project_type: "beat", bpm: 130.0)
    other_user_project = Project.create!(user: @other_producer, name: "Private Vault", project_type: "beat", bpm: 120.0)

    sign_in @producer

    wav = uploaded_temp_file("kick_raga.wav", "audio/wav", "RIFF\x00\x00\x00\x00WAVEfmt ")
    assert_difference -> { project_a.sound_library_items.count }, 1 do
      post workstation_sound_library_items_url,
           params: { sound_library_item: { project_id: project_a.id, files: [ wav ] } },
           as: :turbo_stream
    end

    assert_response :success
    assert_includes response.body, "sound_browser_folder_items_project_#{project_a.id}"
    assert_includes response.body, "sound_browser_folder_count_project_#{project_a.id}"

    # JSON upload (used by live recording) returns folder DOM targets and links to project
    rec_wav = uploaded_temp_file("rec_take_1.wav", "audio/wav", "RIFF\x00\x00\x00\x00WAVEfmt ")
    assert_difference -> { project_a.sound_library_items.count }, 1 do
      post workstation_sound_library_items_url(format: :json),
           params: { sound_library_item: { project_id: project_a.id, file: rec_wav } }
    end

    assert_response :success
    json = JSON.parse(response.body)
    assert_equal project_a.id, json["items"].first["project_id"]
    assert_equal "sound_browser_folder_items_project_#{project_a.id}", json["folder_list_dom_id"]
    assert_equal "sound_browser_folder_count_project_#{project_a.id}", json["folder_count_dom_id"]
    assert_equal 2, json["folder_count"]

    # Unauthorized project_id must not be linked
    sneaky_wav = uploaded_temp_file("sneaky.wav", "audio/wav", "RIFF\x00\x00\x00\x00WAVEfmt ")
    post workstation_sound_library_items_url,
         params: { sound_library_item: { project_id: other_user_project.id, files: [ sneaky_wav ] } },
         as: :turbo_stream
    assert_response :success
    assert_nil @producer.sound_library_items.find_by!(title: "sneaky.wav").project_id
  end

  test "organizes My Samples drawer into project folders with active project first and other projects accessible" do
    project_a = Project.create!(user: @producer, name: "Alpha Beat", project_type: "beat", bpm: 140.0)
    project_b = Project.create!(user: @producer, name: "Beta Ambient", project_type: "album", bpm: 95.0)

    sample_a = @producer.sound_library_items.new(project: project_a)
    sample_a.file.attach(io: StringIO.new("RIFFWAVE"), filename: "alpha_kick.wav", content_type: "audio/wav")
    sample_a.save!

    sample_b = @producer.sound_library_items.new(project: project_b)
    sample_b.file.attach(io: StringIO.new("RIFFWAVE"), filename: "beta_pad.wav", content_type: "audio/wav")
    sample_b.save!

    unassigned = @producer.sound_library_items.new
    unassigned.file.attach(io: StringIO.new("RIFFWAVE"), filename: "general_fx.wav", content_type: "audio/wav")
    unassigned.save!

    sign_in @producer

    # Open workstation on Alpha Beat
    get workstation_url(project_uuid: project_a.uuid)
    assert_response :success

    # Upload form carries active project_id
    assert_select "[data-zone='sound-browser'] input[name='sound_library_item[project_id]'][value='#{project_a.id}']"

    # Alpha Beat folder is current and expanded by default, containing alpha_kick.wav
    assert_select "#sound_browser_folder_project_#{project_a.id}[data-current-project='true'][data-folder-open='true']" do
      assert_select "#sound_browser_folder_count_project_#{project_a.id}", "1"
      assert_select "#sound_browser_folder_items_project_#{project_a.id} #sound_library_item_#{sample_a.id}", /alpha_kick\.wav/
    end

    # Beta Ambient folder is present, collapsed by default, and contains beta_pad.wav
    assert_select "#sound_browser_folder_project_#{project_b.id}[data-current-project='false'][data-folder-open='false']" do
      assert_select "#sound_browser_folder_count_project_#{project_b.id}", "1"
      assert_select "#sound_browser_folder_items_project_#{project_b.id} #sound_library_item_#{sample_b.id}", /beta_pad\.wav/
    end

    # Unassigned sample is in the General Library folder
    assert_select "#sound_browser_folder_unassigned #sound_library_item_#{unassigned.id}", /general_fx\.wav/

    # Active project folder appears before other project folders
    assert_operator response.body.index("sound_browser_folder_project_#{project_a.id}"), :<, response.body.index("sound_browser_folder_project_#{project_b.id}")

    # Switch to Beta Ambient -> Beta becomes current & expanded, Alpha becomes collapsed
    get workstation_url(project_uuid: project_b.uuid)
    assert_response :success
    assert_select "#sound_browser_folder_project_#{project_b.id}[data-current-project='true'][data-folder-open='true']"
    assert_select "#sound_browser_folder_project_#{project_a.id}[data-current-project='false'][data-folder-open='false']"
    assert_operator response.body.index("sound_browser_folder_project_#{project_b.id}"), :<, response.body.index("sound_browser_folder_project_#{project_a.id}")

    # Deleting sample from Beta Ambient updates that folder's count and shows its empty hint
    assert_difference -> { project_b.sound_library_items.count }, -1 do
      delete workstation_sound_library_item_url(sample_b), as: :turbo_stream
    end
    assert_response :success
    assert_includes response.body, "sound_browser_folder_count_project_#{project_b.id}"
    assert_includes response.body, "sound_browser_folder_empty_project_#{project_b.id}"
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
